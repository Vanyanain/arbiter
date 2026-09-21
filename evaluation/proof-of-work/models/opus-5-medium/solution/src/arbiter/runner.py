"""Sandboxed execution of a submission under per-test resource limits
(instruction.md sections 4.2 and 4.7)."""

import errno
import math
import os
import select
import signal
import subprocess
import sys
import time

__all__ = ["RunResult", "run_batch", "run_interactive", "child_env"]

_IS_LINUX = sys.platform.startswith("linux")
_CLK_TCK = 100
try:
    _CLK_TCK = os.sysconf("SC_CLK_TCK") or 100
except (ValueError, OSError):
    pass
_PAGE_KB = 4
try:
    _PAGE_KB = (os.sysconf("SC_PAGE_SIZE") or 4096) // 1024
except (ValueError, OSError):
    pass

POLL_SECONDS = 0.002
GROUP_SCAN_SECONDS = 0.040
BSD_SCAN_SECONDS = 0.012
DRAIN_GRACE = 0.25


class RunResult(object):
    def __init__(self):
        self.killed_for = None      # None | "cpu" | "wall" | "rss" | "stdout"
        self.exit_code = None
        self.signal_name = None
        self.stdout = b""
        self.stdout_bytes = 0
        self.cpu_ms = 0
        self.rss_kb = 0
        self.wall_ms = 0
        self.spawn_failed = False


def child_env(scratch):
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": scratch,
        "TMPDIR": scratch,
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONHASHSEED": "0",
        "NODE_OPTIONS": "",
    }
    return env


# --------------------------------------------------------------------------
# resource sampling
# --------------------------------------------------------------------------

def _read_proc_stat(pid):
    try:
        with open("/proc/%d/stat" % pid, "rb") as fh:
            raw = fh.read()
    except (IOError, OSError):
        return None
    close = raw.rfind(b")")
    if close < 0:
        return None
    fields = raw[close + 2:].split()
    if len(fields) < 22:
        return None
    return fields


def _sample_main(pid):
    """(cpu_ms, rss_kb) for one process, or None."""
    fields = _read_proc_stat(pid)
    if fields is None:
        return None
    try:
        ticks = int(fields[11]) + int(fields[12]) + int(fields[13]) + int(fields[14])
        rss_pages = int(fields[21])
    except (ValueError, IndexError):
        return None
    return (ticks * 1000 // _CLK_TCK, rss_pages * _PAGE_KB)


def _sample_group(pgid, main_pid):
    """(cpu_ms, rss_kb) summed over every live member of the process group."""
    total_ticks = 0
    total_rss = 0
    try:
        names = os.listdir("/proc")
    except (IOError, OSError):
        return None
    for name in names:
        if not name.isdigit():
            continue
        pid = int(name)
        fields = _read_proc_stat(pid)
        if fields is None:
            continue
        try:
            if int(fields[2]) != pgid:      # field 5: pgrp
                continue
            total_ticks += int(fields[11]) + int(fields[12])
            if pid == main_pid:
                total_ticks += int(fields[13]) + int(fields[14])
            total_rss += int(fields[21]) * _PAGE_KB
        except (ValueError, IndexError):
            continue
    return (total_ticks * 1000 // _CLK_TCK, total_rss)


def _sample_bsd(pgid):
    """Fallback sampler for platforms without /proc."""
    try:
        out = subprocess.check_output(
            ["ps", "-o", "pgid=,rss=,time=", "-A"],
            stderr=subprocess.DEVNULL)
    except Exception:
        return None
    cpu_ms = 0
    rss_kb = 0
    for line in out.decode("ascii", "replace").splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        try:
            if int(parts[0]) != pgid:
                continue
            rss_kb += int(parts[1])
        except ValueError:
            continue
        cpu_ms += _parse_bsd_time(parts[2])
    return (cpu_ms, rss_kb)


def _parse_bsd_time(text):
    days = 0
    if "-" in text:
        head, text = text.split("-", 1)
        try:
            days = int(head)
        except ValueError:
            days = 0
    pieces = text.split(":")
    try:
        values = [float(p) for p in pieces]
    except ValueError:
        return 0
    seconds = 0.0
    for value in values:
        seconds = seconds * 60 + value
    return int((days * 86400 + seconds) * 1000)


class _Sampler(object):
    def __init__(self, pid, pgid):
        self.pid = pid
        self.pgid = pgid
        self.cpu_ms = 0
        self.rss_kb = 0
        self._last_group = 0.0

    def poll(self, now, force=False):
        if _IS_LINUX:
            sample = _sample_main(self.pid)
            if sample is not None:
                self._absorb(sample)
            if force or now - self._last_group >= GROUP_SCAN_SECONDS:
                self._last_group = now
                grouped = _sample_group(self.pgid, self.pid)
                if grouped is not None:
                    self._absorb(grouped)
        else:
            if force or now - self._last_group >= BSD_SCAN_SECONDS:
                self._last_group = now
                grouped = _sample_bsd(self.pgid)
                if grouped is not None:
                    self._absorb(grouped)

    def _absorb(self, sample):
        cpu_ms, rss_kb = sample
        if cpu_ms > self.cpu_ms:
            self.cpu_ms = cpu_ms
        if rss_kb > self.rss_kb:
            self.rss_kb = rss_kb


# --------------------------------------------------------------------------
# spawning
# --------------------------------------------------------------------------

def _apply_limits(limits):
    import resource
    cpu_ms = limits.get("cpu_ms")
    if cpu_ms:
        # A loose backstop only: the parent polls and kills precisely. Keeping
        # slack here avoids charging a submission for the harness's own noise.
        soft = max(2, int(math.ceil(cpu_ms / 1000.0)) + 2)
        try:
            resource.setrlimit(resource.RLIMIT_CPU, (soft, soft + 2))
        except (ValueError, OSError):
            pass
    memory_kb = limits.get("memory_kb")
    if memory_kb:
        backstop = (memory_kb * 8 + 2 * 1024 * 1024) * 1024
        for name in ("RLIMIT_AS", "RLIMIT_DATA"):
            limit = getattr(resource, name, None)
            if limit is None:
                continue
            try:
                resource.setrlimit(limit, (backstop, backstop))
            except (ValueError, OSError):
                pass


def _spawn(argv, cwd, env, stdin_fd, stdout_fd, limits):
    """fork/exec a child in its own session. Returns the pid."""
    pid = os.fork()
    if pid != 0:
        return pid
    # --- child ---
    try:
        os.setsid()
        devnull = os.open(os.devnull, os.O_RDWR)
        os.dup2(stdin_fd, 0)
        os.dup2(stdout_fd, 1)
        os.dup2(devnull, 2)
        try:
            max_fd = os.sysconf("SC_OPEN_MAX")
        except (ValueError, OSError):
            max_fd = 1024
        os.closerange(3, min(int(max_fd), 4096))
        os.chdir(cwd)
        _apply_limits(limits)
        os.execvpe(argv[0], argv, env)
    except BaseException:
        pass
    os._exit(127)


def _reap(pid, blocking=False):
    flags = 0 if blocking else os.WNOHANG
    try:
        done, status, usage = os.wait4(pid, flags)
    except ChildProcessError:
        return (pid, 0, None)
    except OSError as exc:
        if exc.errno == errno.EINTR:
            return (0, 0, None)
        return (pid, 0, None)
    if done == 0:
        return (0, 0, None)
    return (done, status, usage)


def _kill_group(pgid, pid):
    for target, killer in ((pgid, os.killpg), (pid, os.kill)):
        try:
            killer(target, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            pass


def _decode_status(result, status):
    if os.WIFSIGNALED(status):
        try:
            result.signal_name = signal.Signals(os.WTERMSIG(status)).name
        except ValueError:
            result.signal_name = "SIG%d" % os.WTERMSIG(status)
        result.exit_code = None
    elif os.WIFEXITED(status):
        result.exit_code = os.WEXITSTATUS(status)
        result.signal_name = None
    else:
        result.exit_code = None
        result.signal_name = "SIGKILL"


def _usage_cpu_ms(usage):
    if usage is None:
        return 0
    return int(round((usage.ru_utime + usage.ru_stime) * 1000))


def _usage_rss_kb(usage):
    if usage is None:
        return 0
    value = getattr(usage, "ru_maxrss", 0)
    if not _IS_LINUX:
        value = value // 1024      # BSD reports bytes
    return int(value)


# --------------------------------------------------------------------------
# batch execution
# --------------------------------------------------------------------------

def run_batch(argv, cwd, env, stdin_path, limits):
    """Run the submission with a file on stdin, under the given limits."""
    result = RunResult()
    out_limit = int(limits["output_kb"]) * 1024
    wall_limit = limits["wall_ms"] / 1000.0
    cpu_limit_ms = int(limits["cpu_ms"])
    memory_kb = int(limits["memory_kb"])

    try:
        stdin_fd = os.open(stdin_path, os.O_RDONLY)
    except OSError:
        stdin_fd = os.open(os.devnull, os.O_RDONLY)
    read_fd, write_fd = os.pipe()
    os.set_blocking(read_fd, False)

    started = time.monotonic()
    try:
        pid = _spawn(argv, cwd, env, stdin_fd, write_fd, limits)
    except OSError:
        os.close(stdin_fd)
        os.close(read_fd)
        os.close(write_fd)
        result.spawn_failed = True
        result.exit_code = 127
        return result
    os.close(stdin_fd)
    os.close(write_fd)

    sampler = _Sampler(pid, pid)
    chunks = []
    captured = 0
    total_out = 0
    poller = select.poll()
    poller.register(read_fd, select.POLLIN)
    eof = False
    exited = False
    exited_at = None
    status = 0
    usage = None

    while True:
        if not eof:
            events = poller.poll(POLL_SECONDS * 1000)
            if events:
                try:
                    data = os.read(read_fd, 65536)
                except (BlockingIOError, InterruptedError):
                    data = None
                except OSError:
                    data = b""
                if data == b"":
                    eof = True
                elif data:
                    total_out += len(data)
                    if captured < out_limit + 1:
                        chunks.append(data)
                        captured += len(data)
        else:
            time.sleep(POLL_SECONDS)

        now = time.monotonic()
        elapsed = now - started

        if total_out > out_limit:
            result.killed_for = "stdout"
            break

        if not exited:
            done, status, usage = _reap(pid)
            if done:
                exited = True
                exited_at = now

        sampler.poll(now, force=exited)

        if sampler.rss_kb > memory_kb:
            result.killed_for = "rss"
            break
        if sampler.cpu_ms > cpu_limit_ms:
            result.killed_for = "cpu"
            break

        if exited:
            # The submission itself is gone; only drain what is already there.
            if eof:
                break
            if now - exited_at > DRAIN_GRACE or elapsed > wall_limit:
                break
        elif elapsed > wall_limit:
            result.killed_for = "wall"
            break

    result.wall_ms = int((time.monotonic() - started) * 1000)

    # Always tear the whole group down: a submission that forks must not
    # leave survivors behind, even when it exited cleanly itself.
    _kill_group(pid, pid)
    if not exited:
        deadline = time.monotonic() + 1.0
        while time.monotonic() < deadline:
            done, status, usage = _reap(pid)
            if done:
                exited = True
                break
            time.sleep(0.002)
        if not exited:
            done, status, usage = _reap(pid, blocking=True)

    # Drain whatever is already buffered, without waiting on escapees.
    if result.killed_for != "stdout":
        deadline = time.monotonic() + DRAIN_GRACE
        while time.monotonic() < deadline:
            ready = poller.poll(5)
            if not ready:
                break
            try:
                data = os.read(read_fd, 65536)
            except (BlockingIOError, OSError):
                break
            if data == b"":
                break
            total_out += len(data)
            if captured < out_limit + 1:
                chunks.append(data)
                captured += len(data)
            if total_out > out_limit:
                result.killed_for = "stdout"
                break
    try:
        poller.unregister(read_fd)
    except (KeyError, OSError):
        pass
    os.close(read_fd)

    _decode_status(result, status)
    result.cpu_ms = max(sampler.cpu_ms, _usage_cpu_ms(usage))
    result.rss_kb = max(sampler.rss_kb, _usage_rss_kb(usage))
    result.stdout_bytes = total_out
    blob = b"".join(chunks)
    if total_out > out_limit:
        result.stdout = blob[:out_limit]
    else:
        result.stdout = blob
    return result


# --------------------------------------------------------------------------
# interactive execution
# --------------------------------------------------------------------------

class InteractiveResult(object):
    def __init__(self):
        self.submission = RunResult()
        self.interactor_exit = None
        self.idle_timeout = False


def run_interactive(sub_argv, sub_cwd, sub_env, inter_argv, inter_cwd, limits):
    """Drive the submission against the interactor (instruction.md 4.7)."""
    outcome = InteractiveResult()
    result = outcome.submission
    out_limit = int(limits["output_kb"]) * 1024
    idle_limit = limits["wall_ms"] / 1000.0
    cpu_limit_ms = int(limits["cpu_ms"])
    memory_kb = int(limits["memory_kb"])

    sub_in_r, sub_in_w = os.pipe()
    sub_out_r, sub_out_w = os.pipe()

    started = time.monotonic()
    pid = _spawn(sub_argv, sub_cwd, sub_env, sub_in_r, sub_out_w, limits)
    os.close(sub_in_r)
    os.close(sub_out_w)
    os.set_blocking(sub_out_r, False)
    os.set_blocking(sub_in_w, False)

    inter_env = dict(os.environ)
    inter_env["PYTHONIOENCODING"] = "utf-8"
    inter = subprocess.Popen(
        inter_argv, cwd=inter_cwd, env=inter_env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, close_fds=True)
    inter_out = inter.stdout.fileno()
    os.set_blocking(inter_out, False)
    inter_in = inter.stdin.fileno()
    os.set_blocking(inter_in, False)

    sampler = _Sampler(pid, pid)
    to_interactor = bytearray()
    to_submission = bytearray()
    chunks = []
    captured = 0
    total_out = 0
    sub_eof = False
    inter_eof = False
    sub_in_closed = False
    inter_in_closed = False
    sub_exited = False
    status = 0
    usage = None
    last_activity = time.monotonic()

    def close_fd(fd):
        try:
            os.close(fd)
        except OSError:
            pass

    while True:
        rlist = []
        wlist = []
        if not sub_eof:
            rlist.append(sub_out_r)
        if not inter_eof:
            rlist.append(inter_out)
        if to_interactor and not inter_in_closed:
            wlist.append(inter_in)
        if to_submission and not sub_in_closed:
            wlist.append(sub_in_w)
        try:
            readable, writable, _ = select.select(rlist, wlist, [], POLL_SECONDS)
        except (OSError, ValueError):
            readable, writable = [], []

        now = time.monotonic()

        for fd in readable:
            try:
                data = os.read(fd, 65536)
            except (BlockingIOError, InterruptedError):
                continue
            except OSError:
                data = b""
            if fd == sub_out_r:
                if data == b"":
                    sub_eof = True
                    continue
                last_activity = now
                total_out += len(data)
                if captured < out_limit + 1:
                    chunks.append(data)
                    captured += len(data)
                to_interactor.extend(data)
            else:
                if data == b"":
                    inter_eof = True
                    continue
                last_activity = now
                to_submission.extend(data)

        for fd in writable:
            buf = to_interactor if fd == inter_in else to_submission
            if not buf:
                continue
            try:
                written = os.write(fd, bytes(buf[:65536]))
            except (BlockingIOError, InterruptedError):
                continue
            except OSError:
                if fd == inter_in:
                    inter_in_closed = True
                else:
                    sub_in_closed = True
                continue
            del buf[:written]

        if sub_eof and not to_interactor and not inter_in_closed:
            inter_in_closed = True
            try:
                inter.stdin.close()
            except (OSError, ValueError):
                pass
        if inter_eof and not to_submission and not sub_in_closed:
            sub_in_closed = True
            close_fd(sub_in_w)

        if total_out > out_limit:
            result.killed_for = "stdout"
            break

        if not sub_exited:
            done, status, usage = _reap(pid)
            if done:
                sub_exited = True

        sampler.poll(now, force=sub_exited)
        if sampler.rss_kb > memory_kb:
            result.killed_for = "rss"
            break
        if sampler.cpu_ms > cpu_limit_ms:
            result.killed_for = "cpu"
            break

        inter_status = inter.poll()
        if inter_status is not None:
            outcome.interactor_exit = inter_status
            break

        if now - last_activity > idle_limit:
            outcome.idle_timeout = True
            result.killed_for = "wall"
            break

    # The interactor has spoken (or a limit fired): give the submission a
    # brief, bounded chance to finish on its own so verdicts stay stable.
    if outcome.interactor_exit is not None and result.killed_for is None:
        deadline = time.monotonic() + 0.25
        while not sub_exited and time.monotonic() < deadline:
            done, status, usage = _reap(pid)
            if done:
                sub_exited = True
                break
            time.sleep(0.002)

    result.wall_ms = int((time.monotonic() - started) * 1000)

    _kill_group(pid, pid)
    if not sub_exited:
        deadline = time.monotonic() + 1.0
        while time.monotonic() < deadline:
            done, status, usage = _reap(pid)
            if done:
                sub_exited = True
                break
            time.sleep(0.002)
        if not sub_exited:
            done, status, usage = _reap(pid, blocking=True)

    if outcome.interactor_exit is None:
        try:
            outcome.interactor_exit = inter.wait(timeout=0.5)
        except Exception:
            try:
                inter.kill()
            except OSError:
                pass
            try:
                outcome.interactor_exit = inter.wait(timeout=0.5)
            except Exception:
                outcome.interactor_exit = None

    for stream in (inter.stdin, inter.stdout):
        try:
            if stream is not None:
                stream.close()
        except (OSError, ValueError):
            pass
    if not sub_in_closed:
        close_fd(sub_in_w)
    close_fd(sub_out_r)

    _decode_status(result, status)
    result.cpu_ms = max(sampler.cpu_ms, _usage_cpu_ms(usage))
    result.rss_kb = max(sampler.rss_kb, _usage_rss_kb(usage))
    result.stdout_bytes = total_out
    blob = b"".join(chunks)
    result.stdout = blob[:out_limit] if total_out > out_limit else blob
    return outcome
