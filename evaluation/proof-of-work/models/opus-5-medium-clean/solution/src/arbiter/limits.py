"""Per-process CPU and resident-memory sampling, portable across Linux and
macOS without third-party packages."""

import ctypes
import os
import sys

_LINUX = sys.platform.startswith("linux")
_DARWIN = sys.platform == "darwin"

if _LINUX:
    _TICK = os.sysconf("SC_CLK_TCK")
    _PAGE = os.sysconf("SC_PAGE_SIZE")


def _linux_usage(pid):
    try:
        with open("/proc/%d/stat" % pid, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    close = data.rfind(b")")
    if close < 0:
        return None
    fields = data[close + 2:].split()
    try:
        ticks = int(fields[11]) + int(fields[12]) + int(fields[13]) + int(fields[14])
        rss_pages = int(fields[21])
    except (IndexError, ValueError):
        return None
    return (ticks * 1000.0) / _TICK, (rss_pages * _PAGE) // 1024


class _RUsageInfoV2(ctypes.Structure):
    _fields_ = [
        ("ri_uuid", ctypes.c_uint8 * 16),
        ("ri_user_time", ctypes.c_uint64),
        ("ri_system_time", ctypes.c_uint64),
        ("ri_pkg_idle_wkups", ctypes.c_uint64),
        ("ri_interrupt_wkups", ctypes.c_uint64),
        ("ri_pageins", ctypes.c_uint64),
        ("ri_wired_size", ctypes.c_uint64),
        ("ri_resident_size", ctypes.c_uint64),
        ("ri_phys_footprint", ctypes.c_uint64),
        ("ri_proc_start_abstime", ctypes.c_uint64),
        ("ri_proc_exit_abstime", ctypes.c_uint64),
        ("ri_child_user_time", ctypes.c_uint64),
        ("ri_child_system_time", ctypes.c_uint64),
        ("ri_child_pkg_idle_wkups", ctypes.c_uint64),
        ("ri_child_interrupt_wkups", ctypes.c_uint64),
        ("ri_child_pageins", ctypes.c_uint64),
        ("ri_child_elapsed_abstime", ctypes.c_uint64),
        ("ri_diskio_bytesread", ctypes.c_uint64),
        ("ri_diskio_byteswritten", ctypes.c_uint64),
    ]


class _Timebase(ctypes.Structure):
    _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]


_libc = None
_TB_SCALE = 1.0
if _DARWIN:
    try:
        _libc = ctypes.CDLL("libc.dylib", use_errno=True)
        _libc.proc_pid_rusage.argtypes = [
            ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)
        ]
        tb = _Timebase()
        if _libc.mach_timebase_info(ctypes.byref(tb)) == 0 and tb.denom:
            _TB_SCALE = float(tb.numer) / float(tb.denom)
    except OSError:
        _libc = None


def _darwin_usage(pid):
    if _libc is None:
        return None
    info = _RUsageInfoV2()
    rc = _libc.proc_pid_rusage(
        ctypes.c_int(pid), ctypes.c_int(2),
        ctypes.cast(ctypes.byref(info), ctypes.POINTER(ctypes.c_void_p)),
    )
    if rc != 0:
        return None
    cpu_ns = (info.ri_user_time + info.ri_system_time
              + info.ri_child_user_time + info.ri_child_system_time)
    return (cpu_ns * _TB_SCALE) / 1e6, info.ri_resident_size // 1024


def usage(pid):
    """Return (cpu_ms, rss_kb) for a live process, or None if unavailable."""
    if _LINUX:
        return _linux_usage(pid)
    if _DARWIN:
        return _darwin_usage(pid)
    return None
