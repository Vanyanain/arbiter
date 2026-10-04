"""Reading, replaying and auditing session.jsonl."""

import hashlib
import json
import os
from array import array

from . import canon
from .buffer import TextBuffer

GENESIS = hashlib.sha256(b'arbiter-v1').hexdigest()

MAX_SEQ = 1 << 26

EVENT_TYPES = ('insert', 'delete', 'paste', 'focus', 'run', 'snapshot')

SEVERITY_RANK = {'low': 1, 'medium': 2, 'high': 3}

# Replay statuses, worst first.
_STATUS_RANK = ('MALFORMED', 'INCOMPLETE', 'DIVERGENT', 'OK')


def event_canon(ev):
    return canon.dumps(ev)


class LogIndex(object):
    """A per-event index: where each sequence number lives in the file.

    Holds three machine-word arrays keyed by sequence number, so its size
    grows with the *number* of events and not with the size of the log.
    """

    def __init__(self):
        self.off = array('q')
        self.ln = array('i')
        self.fp = array('q')
        self.present = bytearray()
        self.conflict = bytearray()
        self.max_seq = 0
        self.bad_lines = 0
        self.total_lines = 0
        self.alt = {}

    def _ensure(self, seq):
        n = len(self.present)
        if seq < n:
            return
        want = seq + 1
        if want < 2 * n:
            want = 2 * n
        if want < 1024:
            want = 1024
        add = want - n
        self.present.extend(b'\x00' * add)
        self.conflict.extend(b'\x00' * add)
        self.off.frombytes(b'\x00' * (8 * add))
        self.ln.frombytes(b'\x00' * (4 * add))
        self.fp.frombytes(b'\x00' * (8 * add))

    def add(self, seq, off, ln, fp):
        self._ensure(seq)
        if self.present[seq]:
            if self.fp[seq] != fp and seq not in self.alt:
                self.conflict[seq] = 1
                self.alt[seq] = (off, ln)
            return
        self.present[seq] = 1
        self.off[seq] = off
        self.ln[seq] = ln
        self.fp[seq] = fp
        if seq > self.max_seq:
            self.max_seq = seq


def _fingerprint(raw):
    return int.from_bytes(hashlib.blake2b(raw, digest_size=8).digest(), 'big',
                          signed=True)


def _valid_event(ev):
    if not isinstance(ev, dict):
        return False
    seq = ev.get('seq')
    if not isinstance(seq, int) or isinstance(seq, bool):
        return False
    if seq < 1 or seq > MAX_SEQ:
        return False
    if not isinstance(ev.get('type'), str):
        return False
    return True


def scan(path):
    """One streaming pass: index every event by sequence number."""
    idx = LogIndex()
    try:
        fh = open(path, 'rb')
    except OSError:
        return idx, False
    with fh:
        pos = 0
        for raw in fh:
            start = pos
            pos += len(raw)
            line = raw.strip()
            if not line:
                continue
            idx.total_lines += 1
            try:
                ev = json.loads(line.decode('utf-8'))
            except Exception:
                idx.bad_lines += 1
                continue
            if not _valid_event(ev):
                idx.bad_lines += 1
                continue
            idx.add(ev['seq'], start, len(raw), _fingerprint(line))
    return idx, True


def _resolve_conflicts(path, idx):
    """A repeated line is only a conflict if it is a different event."""
    if not idx.alt:
        return
    with open(path, 'rb') as fh:
        for seq, (off, ln) in list(idx.alt.items()):
            try:
                fh.seek(idx.off[seq])
                a = json.loads(fh.read(idx.ln[seq]).strip().decode('utf-8'))
                fh.seek(off)
                b = json.loads(fh.read(ln).strip().decode('utf-8'))
            except Exception:
                continue
            if canon.dumps(a) == canon.dumps(b):
                idx.conflict[seq] = 0


def _structural_prefix(idx):
    """Walk sequence numbers from 1; stop at the first gap or conflict."""
    seq = 1
    stop_kind = None
    stop_seq = None
    max_seq = idx.max_seq
    present = idx.present
    conflict = idx.conflict
    while seq <= max_seq:
        if not present[seq]:
            stop_kind = 'gap'
            stop_seq = seq
            break
        if conflict[seq]:
            stop_kind = 'conflict'
            stop_seq = seq
            break
        seq += 1
    return seq - 1, stop_kind, stop_seq


def _iter_events(path, idx, count):
    """Yield the first `count` events in sequence order."""
    if count <= 0:
        return
    with open(path, 'rb') as fh:
        expected = 0
        for seq in range(1, count + 1):
            off = idx.off[seq]
            if off != expected:
                fh.seek(off)
            raw = fh.read(idx.ln[seq])
            expected = off + len(raw)
            yield seq, json.loads(raw.strip().decode('utf-8'))


class Analysis(object):
    pass


class _Bail(Exception):
    pass


def _fast_events(path, state):
    """Stream a log that is already in order; bail out if it is not."""
    expect = 1
    with open(path, 'rb') as fh:
        for raw in fh:
            line = raw.strip()
            if not line:
                continue
            try:
                ev = json.loads(line.decode('utf-8'))
            except Exception:
                raise _Bail()
            if not _valid_event(ev) or ev['seq'] != expect:
                raise _Bail()
            expect += 1
            yield expect - 1, ev
    state['count'] = expect - 1


def analyse(bundle, entry=None, want_heads=()):
    path = os.path.join(bundle, 'session.jsonl')
    if os.path.isfile(path):
        state = {}
        try:
            return _analyse(bundle, path, entry, want_heads,
                            _fast_events(path, state), state)
        except _Bail:
            pass
    return _analyse(bundle, path, entry, want_heads, None, None)


def _analyse(bundle, path, entry, want_heads, source, state):
    """Replay and chain a bundle's session log in a single pass."""
    if source is None:
        idx, existed = scan(path)
        _resolve_conflicts(path, idx)
        count, stop_kind, stop_seq = _structural_prefix(idx)
        bad_lines = idx.bad_lines
        source = _iter_events(path, idx, count)
    else:
        existed = True
        count = None
        stop_kind = None
        stop_seq = None
        bad_lines = 0

    a = Analysis()
    a.count = count or 0
    a.events_applied = 0
    a.stopped_at_seq = None
    a.status = 'OK'
    a.deleted_fragments = []
    a.inserted = 0
    a.deleted = 0
    a.ext = 0
    a.intl = 0
    a.runs = 0
    a.root = GENESIS
    a.log_missing = not existed
    a.heads = {}
    if count is None:
        wanted = set(s for s in want_heads if isinstance(s, int))
    else:
        wanted = set(s for s in want_heads
                     if isinstance(s, int) and 1 <= s <= count)

    buf = TextBuffer()
    chain = GENESIS
    applying = True
    first_seq = None
    last_seq = None
    prev_type = None
    prev_focus = None
    seen_run = False
    any_run = False
    ext_pastes = []          # (seq, length)
    pre_run_pastes = []      # (seq, length)
    focus_pastes = []        # (seq, length)
    del_seqs = []

    hard_stop = None         # ('MALFORMED'|'DIVERGENT', seq)

    for seq, ev in source:
        chain = hashlib.sha256((chain + canon.dumps_flat(ev)).encode('utf-8')).hexdigest()
        if seq in wanted:
            a.heads[seq] = chain
        if not applying:
            continue
        et = ev.get('type')
        ok = True
        if et == 'insert' or et == 'paste':
            pos = ev.get('pos')
            text = ev.get('text')
            if not isinstance(pos, int) or isinstance(pos, bool) or \
                    not isinstance(text, str) or pos < 0 or pos > len(buf):
                ok = False
            else:
                buf.insert(pos, text)
                n = len(text)
                if et == 'insert':
                    a.inserted += n
                else:
                    origin = ev.get('origin')
                    if origin == 'external':
                        a.ext += n
                        ext_pastes.append((seq, n))
                        if not seen_run:
                            pre_run_pastes.append((seq, n))
                        if prev_type == 'focus' and prev_focus == 'gained':
                            focus_pastes.append((seq, n))
                    elif origin == 'internal':
                        a.intl += n
                    else:
                        ok = False
        elif et == 'delete':
            pos = ev.get('pos')
            ln = ev.get('len')
            if not isinstance(pos, int) or isinstance(pos, bool) or \
                    not isinstance(ln, int) or isinstance(ln, bool) or \
                    pos < 0 or ln < 0 or pos + ln > len(buf):
                ok = False
            else:
                gone = buf.delete(pos, ln)
                a.deleted += ln
                if ln:
                    del_seqs.append((seq, ln))
                a.deleted_fragments.append({'seq': seq, 'text': gone})
        elif et == 'focus':
            if ev.get('state') not in ('lost', 'gained'):
                ok = False
        elif et == 'run':
            a.runs += 1
            any_run = True
        elif et == 'snapshot':
            want = ev.get('sha256')
            got = _buffer_sha(buf)
            if not isinstance(want, str) or want.lower() != got:
                hard_stop = ('DIVERGENT', seq)
                applying = False
                continue
        else:
            ok = False

        if not ok:
            hard_stop = ('MALFORMED', seq)
            applying = False
            continue

        a.events_applied += 1
        if first_seq is None:
            first_seq = seq
        last_seq = seq
        if et == 'run':
            seen_run = True
        prev_type = et
        if et == 'focus':
            prev_focus = ev.get('state')

    if count is None:
        count = state.get('count', 0)
        a.count = count
    a.root = chain
    a.final_sha256 = _buffer_sha(buf)
    a.final_chars = len(buf)

    # Status
    statuses = []
    if hard_stop is not None:
        statuses.append(hard_stop[0])
        a.stopped_at_seq = hard_stop[1]
    if stop_kind == 'gap':
        statuses.append('INCOMPLETE')
        if a.stopped_at_seq is None:
            a.stopped_at_seq = stop_seq
    elif stop_kind == 'conflict':
        statuses.append('MALFORMED')
        if a.stopped_at_seq is None:
            a.stopped_at_seq = stop_seq
    if bad_lines:
        statuses.append('MALFORMED')
        if a.stopped_at_seq is None:
            a.stopped_at_seq = count + 1
    a.structural_stop = stop_kind
    a.malformed = 'MALFORMED' in statuses
    a.incomplete = 'INCOMPLETE' in statuses

    if entry is not None and not statuses:
        if not _matches_submission(bundle, entry, a.final_sha256):
            statuses.append('DIVERGENT')

    if statuses:
        a.status = min(statuses, key=lambda s: _STATUS_RANK.index(s))
    else:
        a.status = 'OK'

    a.signals = _signals(a, first_seq, last_seq, ext_pastes, pre_run_pastes,
                         focus_pastes, del_seqs, any_run)
    a.max_severity = None
    best = 0
    for s in a.signals:
        r = SEVERITY_RANK[s['severity']]
        if r > best:
            best = r
            a.max_severity = s['severity']
    return a


def _buffer_sha(buf):
    h = hashlib.sha256()
    for chunk in buf.chunks():
        h.update(chunk.encode('utf-8'))
    return h.hexdigest()


def _matches_submission(bundle, entry, final_sha):
    path = os.path.join(bundle, 'submission', entry)
    try:
        h = hashlib.sha256()
        with open(path, 'rb') as fh:
            while True:
                chunk = fh.read(1 << 20)
                if not chunk:
                    break
                h.update(chunk)
        return h.hexdigest() == final_sha
    except OSError:
        return False


def _signals(a, first_seq, last_seq, ext_pastes, pre_run_pastes, focus_pastes,
             del_seqs, any_run):
    out = []
    final = a.final_chars

    if final > 0 and a.ext > 0:
        pct = a.ext * 100 // final
        if pct >= 20:
            out.append({
                'code': 'EXT_PASTE_VOLUME',
                'from_seq': ext_pastes[0][0],
                'to_seq': ext_pastes[-1][0],
                'severity': 'high' if pct >= 40 else 'medium',
                'value': pct,
            })

    if final > 0 and a.events_applied:
        pct = a.inserted * 100 // final
        if pct < 10:
            out.append({
                'code': 'LOW_EDIT_RATIO',
                'from_seq': first_seq,
                'to_seq': last_seq,
                'severity': 'high',
                'value': pct,
            })

    if del_seqs:
        value = None
        frm = None
        to = None
        for seq, ln in del_seqs:
            if ln >= 100:
                value = ln if value is None else max(value, ln)
                frm = seq if frm is None else min(frm, seq)
                to = seq if to is None else max(to, seq)
        if final > 0:
            pct = a.deleted * 100 // final
            if pct >= 50:
                value = pct if value is None else max(value, pct)
                f = del_seqs[0][0]
                t = del_seqs[-1][0]
                frm = f if frm is None else min(frm, f)
                to = t if to is None else max(to, t)
        if value is not None:
            out.append({
                'code': 'MASS_DELETION',
                'from_seq': frm,
                'to_seq': to,
                'severity': 'medium',
                'value': value,
            })

    if any_run and pre_run_pastes:
        out.append({
            'code': 'PRE_RUN_PASTE',
            'from_seq': pre_run_pastes[0][0],
            'to_seq': pre_run_pastes[-1][0],
            'severity': 'high',
            'value': sum(n for _, n in pre_run_pastes),
        })

    if focus_pastes:
        out.append({
            'code': 'PASTE_AFTER_FOCUS',
            'from_seq': focus_pastes[0][0],
            'to_seq': focus_pastes[-1][0],
            'severity': 'high',
            'value': sum(n for _, n in focus_pastes),
        })

    out.sort(key=lambda s: (s['code'], s['from_seq'], s['to_seq']))
    return out


def session_report(a):
    return {
        'schema': 'arbiter/session/1',
        'status': a.status,
        'stopped_at_seq': a.stopped_at_seq,
        'events_applied': a.events_applied,
        'final_sha256': a.final_sha256,
        'deleted_fragments': a.deleted_fragments,
        'signals': a.signals,
        'max_severity': a.max_severity,
        'stats': {
            'inserted_chars': a.inserted,
            'deleted_chars': a.deleted,
            'final_chars': a.final_chars,
            'pasted_external_chars': a.ext,
            'pasted_internal_chars': a.intl,
            'run_count': a.runs,
        },
    }


def read_sig(bundle):
    try:
        with open(os.path.join(bundle, 'session.sig'), 'rb') as fh:
            sig = json.loads(fh.read().decode('utf-8'))
    except Exception:
        return None
    if not isinstance(sig, dict) or not isinstance(sig.get('root'), str):
        return None
    return sig


def sig_checkpoints(sig):
    if sig is None:
        return []
    cps = []
    raw = sig.get('checkpoints')
    if isinstance(raw, list):
        for cp in raw:
            if isinstance(cp, dict) and isinstance(cp.get('seq'), int) and \
                    not isinstance(cp.get('seq'), bool) and \
                    isinstance(cp.get('h'), str):
                cps.append((cp['seq'], cp['h']))
    cps.sort()
    return cps


def audit_report(bundle, a, sig):
    status = 'OK'
    broken = None
    if a.malformed:
        status = 'MALFORMED'
    elif a.incomplete:
        status = 'INCOMPLETE'
    elif sig is None:
        status = 'INCOMPLETE'
    else:
        interval = sig.get('interval')
        if not isinstance(interval, int) or isinstance(interval, bool) or interval < 1:
            interval = 1
        cps = sig_checkpoints(sig)
        heads = a.heads
        prev = 0
        for seq, h in cps:
            if heads.get(seq) != h:
                broken = [prev + 1, seq]
                status = 'BROKEN'
                break
            prev = seq
        if broken is None and sig['root'] != a.root:
            status = 'BROKEN'
            start = prev + 1
            end = start + interval - 1
            if end > a.count:
                end = a.count
            if end < start:
                end = start
            broken = [start, end]
    return {
        'schema': 'arbiter/audit/1',
        'status': status,
        'count': a.count,
        'root': a.root,
        'broken_interval': broken,
    }
