"""Live CPU and resident-memory sampling for a process group."""

import os
import platform
import resource
import subprocess

_SYSTEM = platform.system()

try:
    _CLK = float(os.sysconf('SC_CLK_TCK'))
except (ValueError, OSError):
    _CLK = 100.0
_PAGE_KB = resource.getpagesize() // 1024 or 1

POLL_INTERVAL = 0.004 if _SYSTEM == 'Linux' else 0.02


def _linux_tree(pid):
    seen = []
    stack = [pid]
    while stack:
        p = stack.pop()
        seen.append(p)
        try:
            tasks = os.listdir('/proc/%d/task' % p)
        except OSError:
            continue
        for tid in tasks:
            try:
                with open('/proc/%d/task/%s/children' % (p, tid), 'rb') as fh:
                    data = fh.read()
            except OSError:
                continue
            for part in data.split():
                try:
                    stack.append(int(part))
                except ValueError:
                    pass
    return seen


def _linux_sample(pid):
    cpu = 0.0
    rss = 0
    for p in _linux_tree(pid):
        try:
            with open('/proc/%d/stat' % p, 'rb') as fh:
                data = fh.read()
        except OSError:
            continue
        try:
            tail = data[data.rindex(b')') + 2:].split()
            cpu += (int(tail[11]) + int(tail[12]) + int(tail[13]) +
                    int(tail[14])) / _CLK
        except (ValueError, IndexError):
            pass
        try:
            with open('/proc/%d/statm' % p, 'rb') as fh:
                rss += int(fh.read().split()[1]) * _PAGE_KB
        except (OSError, ValueError, IndexError):
            pass
    return cpu, rss


def _parse_ps_time(s):
    s = s.strip()
    if not s:
        return 0.0
    parts = s.split(':')
    try:
        total = 0.0
        for part in parts:
            total = total * 60.0 + float(part)
        return total
    except ValueError:
        return 0.0


def _ps_sample(pid):
    try:
        out = subprocess.run(['ps', '-axo', 'pid=,ppid=,rss=,time='],
                             stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL).stdout
    except Exception:
        return 0.0, 0
    kids = {}
    info = {}
    for line in out.splitlines():
        f = line.split(None, 3)
        if len(f) < 4:
            continue
        try:
            p = int(f[0])
            pp = int(f[1])
            rss = int(f[2])
        except ValueError:
            continue
        info[p] = (rss, _parse_ps_time(f[3].decode('ascii', 'replace')))
        kids.setdefault(pp, []).append(p)
    cpu = 0.0
    rss = 0
    stack = [pid]
    seen = set()
    while stack:
        p = stack.pop()
        if p in seen:
            continue
        seen.add(p)
        if p in info:
            rss += info[p][0]
            cpu += info[p][1]
        stack.extend(kids.get(p, ()))
    return cpu, rss


if _SYSTEM == 'Linux':
    sample = _linux_sample
else:
    sample = _ps_sample
