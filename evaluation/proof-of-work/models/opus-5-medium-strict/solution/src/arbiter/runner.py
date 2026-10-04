"""Running one test: limits, process-group containment and comparison."""

import os
import signal
import subprocess
import threading
import time

from . import compare, sampler


class Outcome(object):
    __slots__ = ('verdict', 'exit_code', 'signal', 'reason', 'paths')

    def __init__(self, verdict, exit_code=None, sig=None, reason=None):
        self.verdict = verdict
        self.exit_code = exit_code
        self.signal = sig
        self.reason = reason
        self.paths = None


def _signame(n):
    try:
        return signal.Signals(n).name
    except (ValueError, AttributeError):
        return 'SIG%d' % n


def _killpg(pid):
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass


def _preexec(cpu_s):
    def inner():
        os.setsid()
        try:
            import resource as _r
            _r.setrlimit(_r.RLIMIT_CPU, (cpu_s, cpu_s + 1))
        except Exception:
            pass
        try:
            import resource as _r
            _r.setrlimit(_r.RLIMIT_CORE, (0, 0))
        except Exception:
            pass
    return inner


def _child_env():
    env = dict(os.environ)
    env.pop('PYTHONSTARTUP', None)
    return env


def run_plain(cmd, cwd, stdin_path, limits, mode, expected_path,
              abs_tol, rel_tol):
    """Run a non-interactive test and decide its verdict."""
    cpu_ms = limits['cpu_ms']
    wall_ms = limits['wall_ms']
    mem_kb = limits['memory_kb']
    out_limit = limits['output_kb'] * 1024

    fin = open(stdin_path, 'rb') if os.path.exists(stdin_path) else \
        open(os.devnull, 'rb')
    try:
        proc = subprocess.Popen(
            cmd, cwd=cwd, stdin=fin, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, preexec_fn=_preexec(
                max(1, int(cpu_ms / 1000.0) + 1)),
            close_fds=True, env=_child_env())
    finally:
        fin.close()

    reader = compare.LimitedReader(proc.stdout, out_limit)
    state = {'match': None}

    def read_body():
        try:
            state['match'] = compare.compare(mode, reader, expected_path,
                                             abs_tol, rel_tol)
            reader.drain()
        except compare.OutputTooLong:
            pass
        except Exception:
            state['match'] = False

    th = threading.Thread(target=read_body)
    th.daemon = True
    th.start()

    start = time.monotonic()
    killed = None
    interval = sampler.POLL_INTERVAL
    # Short tests finish before the first sample, which keeps the per-test
    # cost of a big bundle down to starting the process.
    next_sample = start + 0.015
    while True:
        rc = proc.poll()
        if reader.over:
            killed = 'stdout'
            break
        if rc is not None:
            break
        now = time.monotonic()
        if now >= next_sample:
            cpu, rss = sampler.sample(proc.pid)
            next_sample = time.monotonic() + interval
            if rss > mem_kb:
                killed = 'rss'
                break
            if cpu * 1000.0 > cpu_ms:
                killed = 'cpu'
                break
        if (now - start) * 1000.0 > wall_ms:
            killed = 'wall'
            break
        time.sleep(0.002 if interval > 0.002 else interval)

    _killpg(proc.pid)
    try:
        proc.wait(timeout=5)
    except Exception:
        pass
    th.join(timeout=max(1.0, wall_ms / 1000.0 + 1.0))
    try:
        proc.stdout.close()
    except Exception:
        pass
    th.join(timeout=1.0)

    if killed == 'stdout':
        return Outcome('OLE', None, 'SIGKILL', 'stdout')
    if killed == 'rss':
        return Outcome('MLE', None, 'SIGKILL', 'rss')
    if killed == 'cpu':
        return Outcome('TLE', None, 'SIGKILL', 'cpu')
    if killed == 'wall':
        return Outcome('TLE', None, 'SIGKILL', 'wall')

    rc = proc.returncode
    if rc is None:
        return Outcome('TLE', None, 'SIGKILL', 'wall')
    if rc < 0:
        if -rc == int(signal.SIGXCPU):
            # the rlimit backstop fired before the poller noticed
            return Outcome('TLE', None, 'SIGKILL', 'cpu')
        return Outcome('RE', None, _signame(-rc), None)
    if rc != 0:
        return Outcome('RE', rc, None, None)
    return Outcome('AC' if state['match'] else 'WA', 0, None, None)


def run_interactive(cmd, icmd, cwd, limits):
    """Run a test against an interactor, pumping both directions."""
    cpu_ms = limits['cpu_ms']
    wall_ms = limits['wall_ms']
    mem_kb = limits['memory_kb']
    out_limit = limits['output_kb'] * 1024

    sub_out_r, sub_out_w = os.pipe()
    sub_in_r, sub_in_w = os.pipe()
    int_out_r, int_out_w = os.pipe()
    int_in_r, int_in_w = os.pipe()

    proc = subprocess.Popen(
        cmd, cwd=cwd, stdin=sub_in_r, stdout=sub_out_w,
        stderr=subprocess.DEVNULL,
        preexec_fn=_preexec(max(1, int(cpu_ms / 1000.0) + 1)),
        close_fds=True, env=_child_env())
    inter = subprocess.Popen(
        icmd, cwd=cwd, stdin=int_in_r, stdout=int_out_w,
        stderr=subprocess.DEVNULL, start_new_session=True,
        close_fds=True, env=_child_env())
    for fd in (sub_out_w, sub_in_r, int_out_w, int_in_r):
        os.close(fd)

    last = [time.monotonic()]
    written = [0]
    over = [False]
    lock = threading.Lock()

    def pump(src, dst, count):
        try:
            while True:
                data = os.read(src, 1 << 16)
                if not data:
                    break
                with lock:
                    last[0] = time.monotonic()
                    if count:
                        written[0] += len(data)
                        if written[0] > out_limit:
                            over[0] = True
                            break
                try:
                    os.write(dst, data)
                except OSError:
                    break
        except OSError:
            pass
        try:
            os.close(dst)
        except OSError:
            pass
        try:
            os.close(src)
        except OSError:
            pass

    t1 = threading.Thread(target=pump, args=(sub_out_r, int_in_w, True))
    t2 = threading.Thread(target=pump, args=(int_out_r, sub_in_w, False))
    for t in (t1, t2):
        t.daemon = True
        t.start()

    # Precise ordering: whichever process is seen to exit first decides, and
    # the interactor finishing first kills the submission outright.
    done = {}
    order_lock = threading.Lock()
    inter_first = [False]

    def wait_sub():
        rc = proc.wait()
        with order_lock:
            done['sub'] = rc

    def wait_int():
        rc = inter.wait()
        with order_lock:
            done['int'] = rc
            if 'sub' not in done:
                inter_first[0] = True
                kill_now = True
            else:
                kill_now = False
        if kill_now:
            _killpg(proc.pid)

    w1 = threading.Thread(target=wait_sub)
    w2 = threading.Thread(target=wait_int)
    for t in (w1, w2):
        t.daemon = True
        t.start()

    killed = None
    interval = sampler.POLL_INTERVAL
    while True:
        if over[0]:
            killed = 'stdout'
            break
        with order_lock:
            have_sub = 'sub' in done
            have_int = 'int' in done
        if have_sub and have_int:
            break
        if have_sub or have_int:
            # let the other side settle, bounded by the idle budget
            deadline = time.monotonic() + max(0.5, wall_ms / 1000.0)
            while time.monotonic() < deadline:
                with order_lock:
                    if 'sub' in done and 'int' in done:
                        break
                if over[0]:
                    break
                time.sleep(interval)
            break
        cpu, rss = sampler.sample(proc.pid)
        if rss > mem_kb:
            killed = 'rss'
            break
        if cpu * 1000.0 > cpu_ms:
            killed = 'cpu'
            break
        with lock:
            idle = time.monotonic() - last[0]
        if idle * 1000.0 > wall_ms:
            killed = 'wall'
            break
        time.sleep(interval)

    _killpg(proc.pid)
    try:
        inter.kill()
    except Exception:
        pass
    w1.join(timeout=5)
    w2.join(timeout=5)
    with order_lock:
        sub_rc = done.get('sub')
        inter_rc = done.get('int')
        first = inter_first[0]
    for fd in (sub_out_r, sub_in_w, int_out_r, int_in_w):
        try:
            os.close(fd)
        except OSError:
            pass

    if killed == 'stdout':
        return Outcome('OLE', None, 'SIGKILL', 'stdout')
    if killed == 'rss':
        return Outcome('MLE', None, 'SIGKILL', 'rss')
    if killed == 'cpu':
        return Outcome('TLE', None, 'SIGKILL', 'cpu')
    if killed == 'wall':
        return Outcome('TLE', None, 'SIGKILL', 'wall')

    if first or sub_rc is None:
        # the interactor finished first, so the submission was killed
        verdict = 'AC' if inter_rc == 0 else 'WA'
        return Outcome(verdict, None, 'SIGKILL', None)
    if sub_rc < 0:
        if -sub_rc == int(signal.SIGXCPU):
            return Outcome('TLE', None, 'SIGKILL', 'cpu')
        return Outcome('RE', None, _signame(-sub_rc), None)
    if sub_rc != 0:
        return Outcome('RE', sub_rc, None, None)
    verdict = 'AC' if inter_rc == 0 else 'WA'
    return Outcome(verdict, 0, None, None)
