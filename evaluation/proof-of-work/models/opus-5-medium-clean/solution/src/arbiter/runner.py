"""Runs one test: launches the submission in its own process group, enforces
the four limits by sampling, streams stdin in and stdout through the
comparator, and reports how the process ended."""

import errno
import os
import selectors
import signal
import subprocess
import time

from .compare import make_comparator
from .limits import usage

POLL = 0.002
CHUNK = 1 << 16


def signal_name(num):
    try:
        return signal.Signals(num).name
    except ValueError:
        return "SIG%d" % num


class Outcome:
    __slots__ = ("exit_code", "signal", "reason", "matched")

    def __init__(self):
        self.exit_code = None
        self.signal = None
        self.reason = None
        self.matched = False


def _kill_group(proc):
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except (OSError, ProcessLookupError):
        try:
            proc.kill()
        except OSError:
            pass


def _reap(proc):
    deadline = time.monotonic() + 2.0
    while proc.poll() is None and time.monotonic() < deadline:
        _kill_group(proc)
        time.sleep(0.002)
    if proc.poll() is None:
        try:
            proc.wait(timeout=1.0)
        except Exception:
            pass


def command_for(language, entry_path):
    if language == "node":
        return ["node", entry_path]
    return ["python3", entry_path]


def child_env(pycache_dir):
    env = dict(os.environ)
    env["PYTHONPYCACHEPREFIX"] = pycache_dir
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.pop("PYTHONSTARTUP", None)
    return env


def run_plain(cmd, cwd, env, in_path, limits, comparator):
    """Run a non-interactive test.  Returns an Outcome."""
    out = Outcome()
    cpu_ms = limits["cpu_ms"]
    wall_ms = limits["wall_ms"]
    mem_kb = limits["memory_kb"]
    out_limit = limits["output_kb"] * 1024

    infh = open(in_path, "rb") if in_path else None
    proc = subprocess.Popen(
        cmd, cwd=cwd, env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, start_new_session=True, bufsize=0,
    )
    sel = selectors.DefaultSelector()
    stdout = proc.stdout
    stdin = proc.stdin
    os.set_blocking(stdout.fileno(), False)
    os.set_blocking(stdin.fileno(), False)
    sel.register(stdout, selectors.EVENT_READ)
    if infh is not None:
        sel.register(stdin, selectors.EVENT_WRITE)
    else:
        try:
            stdin.close()
        except OSError:
            pass
        stdin = None

    pending = b""
    src_eof = False
    written = 0
    start = time.monotonic()
    next_sample = start
    killed = None
    stdout_open = True

    try:
        while True:
            events = sel.select(POLL)
            for key, mask in events:
                if key.fileobj is stdout and (mask & selectors.EVENT_READ):
                    try:
                        data = stdout.read(CHUNK)
                    except (BlockingIOError, InterruptedError):
                        data = None
                    except OSError:
                        data = b""
                    if data is None:
                        continue
                    if data == b"":
                        sel.unregister(stdout)
                        stdout_open = False
                    else:
                        written += len(data)
                        if written > out_limit:
                            keep = len(data) - (written - out_limit)
                            if keep > 0:
                                comparator.feed(data[:keep])
                            killed = "stdout"
                            break
                        comparator.feed(data)
                elif stdin is not None and key.fileobj is stdin \
                        and (mask & selectors.EVENT_WRITE):
                    if not pending and not src_eof:
                        pending = infh.read(CHUNK)
                        if not pending:
                            src_eof = True
                    if pending:
                        try:
                            n = stdin.write(pending)
                        except (BlockingIOError, InterruptedError):
                            n = 0
                        except OSError:
                            src_eof = True
                            n = None
                        if n is None:
                            pending = b""
                        elif n:
                            pending = pending[n:]
                    if src_eof and not pending:
                        sel.unregister(stdin)
                        try:
                            stdin.close()
                        except OSError:
                            pass
                        stdin = None
            if killed:
                break

            now = time.monotonic()
            if now >= next_sample:
                next_sample = now + POLL
                u = usage(proc.pid)
                if u is not None:
                    if u[0] > cpu_ms:
                        killed = "cpu"
                        break
                    if u[1] > mem_kb:
                        killed = "rss"
                        break
                if (now - start) * 1000.0 > wall_ms:
                    killed = "wall"
                    break

            if not stdout_open and proc.poll() is not None:
                break
            if proc.poll() is not None and not events:
                # Process gone; drain whatever is left in the pipe.
                if stdout_open:
                    try:
                        rest = stdout.read(CHUNK)
                    except (BlockingIOError, InterruptedError, OSError):
                        rest = b""
                    if rest:
                        written += len(rest)
                        if written > out_limit:
                            killed = "stdout"
                            break
                        comparator.feed(rest)
                        continue
                break
    finally:
        sel.close()
        if killed:
            _kill_group(proc)
        _reap(proc)
        if stdin is not None:
            try:
                stdin.close()
            except OSError:
                pass
        try:
            stdout.close()
        except OSError:
            pass
        if infh is not None:
            infh.close()

    rc = proc.returncode
    if killed:
        out.reason = killed
        out.signal = "SIGKILL"
        out.exit_code = None
        return out
    if rc is not None and rc < 0:
        out.signal = signal_name(-rc)
        out.exit_code = None
    else:
        out.exit_code = rc if rc is not None else 0
    if out.exit_code == 0 and out.signal is None:
        out.matched = comparator.finish()
    else:
        comparator.fail()
    return out


def run_interactive(cmd, cwd, env, interactor_cmd, interactor_cwd,
                    limits, out_limit_kb):
    """Submission and interactor talk to each other; the interactor's exit
    status decides the verdict."""
    out = Outcome()
    cpu_ms = limits["cpu_ms"]
    wall_ms = limits["wall_ms"]
    mem_kb = limits["memory_kb"]
    out_limit = out_limit_kb * 1024

    sub = subprocess.Popen(
        cmd, cwd=cwd, env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, start_new_session=True, bufsize=0,
    )
    itr = subprocess.Popen(
        interactor_cmd, cwd=interactor_cwd, env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, start_new_session=True, bufsize=0,
    )

    for fh in (sub.stdout, sub.stdin, itr.stdout, itr.stdin):
        os.set_blocking(fh.fileno(), False)

    sel = selectors.DefaultSelector()
    sel.register(sub.stdout, selectors.EVENT_READ, "sub_out")
    sel.register(itr.stdout, selectors.EVENT_READ, "itr_out")

    to_itr = bytearray()
    to_sub = bytearray()
    start = time.monotonic()
    next_sample = start
    last_traffic = start
    killed = None
    written = 0
    sub_closed = False
    itr_closed = False

    def pump(dst_fh, buf):
        while buf:
            try:
                n = dst_fh.write(bytes(buf))
            except (BlockingIOError, InterruptedError):
                return True
            except OSError:
                buf.clear()
                return False
            if not n:
                return True
            del buf[:n]
        return True

    try:
        while True:
            for key, _mask in sel.select(POLL):
                tag = key.data
                try:
                    data = key.fileobj.read(CHUNK)
                except (BlockingIOError, InterruptedError):
                    continue
                except OSError:
                    data = b""
                if data is None:
                    continue
                if data == b"":
                    sel.unregister(key.fileobj)
                    if tag == "sub_out":
                        sub_closed = True
                        try:
                            itr.stdin.close()
                        except OSError:
                            pass
                    else:
                        itr_closed = True
                        try:
                            sub.stdin.close()
                        except OSError:
                            pass
                    continue
                last_traffic = time.monotonic()
                if tag == "sub_out":
                    written += len(data)
                    if written > out_limit:
                        killed = "stdout"
                        break
                    to_itr.extend(data)
                    pump(itr.stdin, to_itr)
                else:
                    to_sub.extend(data)
                    pump(sub.stdin, to_sub)
            if killed:
                break
            if to_itr:
                pump(itr.stdin, to_itr)
            if to_sub:
                pump(sub.stdin, to_sub)

            now = time.monotonic()
            if now < next_sample:
                if itr.poll() is not None:
                    break
                continue
            next_sample = now + POLL
            u = usage(sub.pid)
            if u is not None:
                if u[0] > cpu_ms:
                    killed = "cpu"
                    break
                if u[1] > mem_kb:
                    killed = "rss"
                    break
            if (now - start) * 1000.0 > wall_ms or \
                    (now - last_traffic) * 1000.0 > wall_ms:
                killed = "wall"
                break

            if itr.poll() is not None:
                break
            if sub.poll() is not None and sub_closed:
                # Give the interactor a moment to reach its own verdict.
                if itr.poll() is not None:
                    break
    finally:
        sel.close()
        if killed:
            _kill_group(sub)
        if itr.poll() is None:
            if killed is None:
                # Let the interactor reach its own verdict.
                deadline = time.monotonic() + 1.0
                while itr.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.002)
            if itr.poll() is None:
                _kill_group(itr)
        sub_alive = sub.poll() is None
        if sub_alive:
            _kill_group(sub)
            if killed is None:
                killed = "interactor_first"
        _reap(sub)
        _reap(itr)
        for fh in (sub.stdin, sub.stdout, itr.stdin, itr.stdout):
            try:
                fh.close()
            except OSError:
                pass

    if killed in ("cpu", "wall", "rss", "stdout"):
        out.reason = killed
        out.signal = "SIGKILL"
        out.exit_code = None
        return out

    rc = sub.returncode
    if killed == "interactor_first" or (rc is not None and rc < 0):
        if killed == "interactor_first":
            out.signal = "SIGKILL"
        else:
            out.signal = signal_name(-rc)
        out.exit_code = None
    else:
        out.exit_code = rc if rc is not None else 0
    out.matched = (itr.returncode == 0)
    return out
