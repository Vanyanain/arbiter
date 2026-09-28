"""Session reconstruction and the audit chain.

Both operations walk the same ordered, de-duplicated event stream, so they
share one traversal.  The log itself is never held in memory: a single scan
records one file offset and one id fingerprint per sequence number, and events
are re-read from disk when the file turns out not to be in order.
"""

import array
import hashlib
import json
import os

from .jsonw import encode

CHAIN_SEED = hashlib.sha256(b"arbiter-v1").hexdigest()

SEVERITY_RANK = {"low": 1, "medium": 2, "high": 3}


class GapBuffer:
    """Codepoint buffer with O(1) amortised local edits."""

    __slots__ = ("left", "right")

    def __init__(self):
        self.left = []
        self.right = []  # characters after the gap, reversed

    def __len__(self):
        return len(self.left) + len(self.right)

    def _move(self, pos):
        left, right = self.left, self.right
        n = len(left)
        if pos > n:
            k = pos - n
            seg = right[len(right) - k:]
            seg.reverse()
            left.extend(seg)
            del right[len(right) - k:]
        elif pos < n:
            seg = left[pos:]
            seg.reverse()
            right.extend(seg)
            del left[pos:]

    def insert(self, pos, text):
        self._move(pos)
        self.left.extend(text)

    def delete(self, pos, length):
        self._move(pos)
        right = self.right
        cut = right[len(right) - length:]
        del right[len(right) - length:]
        cut.reverse()
        return "".join(cut)

    def text(self):
        tail = self.right[::-1]
        return "".join(self.left) + "".join(tail)

    def sha256(self):
        h = hashlib.sha256()
        h.update("".join(self.left).encode("utf-8"))
        tail = self.right[::-1]
        h.update("".join(tail).encode("utf-8"))
        return h.hexdigest()


class Walk:
    """Applies events in sequence order, accumulating stats and the chain."""

    def __init__(self, collect_fragments=True, marks=None, chain=True):
        self.do_chain = chain
        self.marks = marks or frozenset()
        self.mark_hashes = {}
        self.buf = GapBuffer()
        self.collect_fragments = collect_fragments
        self.fragments = []
        self.events_applied = 0
        self.inserted = 0
        self.deleted = 0
        self.paste_ext = 0
        self.paste_int = 0
        self.run_count = 0
        self.seen_run = False
        self.prev_type = None
        self.prev_focus_state = None
        self.ext_paste_events = []   # (seq, length)
        self.pre_run_pastes = []     # (seq, length)
        self.focus_pastes = []       # (seq, length)
        self.delete_first_seq = None
        self.delete_last_seq = None
        self.max_single_delete = 0
        self.first_seq = None
        self.last_seq = None
        self.status = "OK"
        self.stopped_at_seq = None
        self.active = True
        self.chain = CHAIN_SEED
        self.count = 0

    # -- chain ---------------------------------------------------------
    def chain_event(self, ev):
        self.count += 1
        if not self.do_chain:
            return
        self.chain = hashlib.sha256(
            (self.chain + encode(ev)).encode("utf-8")
        ).hexdigest()
        if self.count in self.marks:
            self.mark_hashes[self.count] = self.chain

    # -- replay --------------------------------------------------------
    def apply(self, ev, seq):
        if not self.active:
            return
        if self.first_seq is None:
            self.first_seq = seq
        self.last_seq = seq
        kind = ev.get("type")
        buf = self.buf
        if kind == "insert" or kind == "paste":
            pos = ev.get("pos")
            text = ev.get("text")
            if not isinstance(pos, int) or isinstance(pos, bool) \
                    or not isinstance(text, str) or pos < 0 or pos > len(buf):
                self._stop("MALFORMED", seq)
                return
            buf.insert(pos, text)
            n = len(text)
            if kind == "insert":
                self.inserted += n
            else:
                origin = ev.get("origin")
                if origin == "external":
                    self.paste_ext += n
                    self.ext_paste_events.append((seq, n))
                    if not self.seen_run:
                        self.pre_run_pastes.append((seq, n))
                    if self.prev_type == "focus" and self.prev_focus_state == "gained":
                        self.focus_pastes.append((seq, n))
                else:
                    self.paste_int += n
        elif kind == "delete":
            pos = ev.get("pos")
            length = ev.get("len")
            if not isinstance(pos, int) or isinstance(pos, bool) \
                    or not isinstance(length, int) or isinstance(length, bool) \
                    or pos < 0 or length < 0 or pos + length > len(buf):
                self._stop("MALFORMED", seq)
                return
            removed = buf.delete(pos, length)
            self.deleted += length
            if self.collect_fragments:
                self.fragments.append({"seq": seq, "text": removed})
            if self.delete_first_seq is None:
                self.delete_first_seq = seq
            self.delete_last_seq = seq
            if length > self.max_single_delete:
                self.max_single_delete = length
        elif kind == "run":
            self.run_count += 1
            self.seen_run = True
        elif kind == "focus":
            state = ev.get("state")
            if state not in ("lost", "gained"):
                self._stop("MALFORMED", seq)
                return
            self.prev_focus_state = state
        elif kind == "snapshot":
            want = ev.get("sha256")
            if buf.sha256() != want:
                self._stop("DIVERGENT", seq)
                return
        else:
            self._stop("MALFORMED", seq)
            return
        self.events_applied += 1
        self.prev_type = kind

    def _stop(self, status, seq):
        self.status = status
        self.stopped_at_seq = seq
        self.active = False

    def structural_stop(self, status, seq):
        if self.active:
            self._stop(status, seq)

    # -- reporting -----------------------------------------------------
    def signals(self):
        out = []
        final = len(self.buf)
        if final > 0:
            if self.paste_ext:
                value = (100 * self.paste_ext) // final
                sev = "high" if value >= 40 else ("medium" if value >= 20 else None)
                if sev:
                    out.append({
                        "code": "EXT_PASTE_VOLUME",
                        "from_seq": self.ext_paste_events[0][0],
                        "to_seq": self.ext_paste_events[-1][0],
                        "severity": sev,
                        "value": value,
                    })
            if self.deleted:
                ratio = (100 * self.deleted) // final
                value = 0
                if self.max_single_delete >= 100:
                    value = self.max_single_delete
                if ratio >= 50 and ratio > value:
                    value = ratio
                if value:
                    out.append({
                        "code": "MASS_DELETION",
                        "from_seq": self.delete_first_seq,
                        "to_seq": self.delete_last_seq,
                        "severity": "medium",
                        "value": value,
                    })
            ratio = (100 * self.inserted) // final
            if ratio < 10:
                out.append({
                    "code": "LOW_EDIT_RATIO",
                    "from_seq": self.first_seq if self.first_seq is not None else 0,
                    "to_seq": self.last_seq if self.last_seq is not None else 0,
                    "severity": "high",
                    "value": ratio,
                })
        for seq, n in self.focus_pastes:
            out.append({
                "code": "PASTE_AFTER_FOCUS",
                "from_seq": seq, "to_seq": seq,
                "severity": "high", "value": n,
            })
        for seq, n in self.pre_run_pastes:
            out.append({
                "code": "PRE_RUN_PASTE",
                "from_seq": seq, "to_seq": seq,
                "severity": "high", "value": n,
            })
        out.sort(key=lambda s: (s["code"], s["from_seq"], s["to_seq"]))
        return out


def _line_id(fh, offset):
    fh.seek(offset)
    line = fh.readline()
    try:
        return json.loads(line).get("id")
    except Exception:
        return None


class LogIndex:
    """seq -> file offset, plus a fingerprint of the id that claimed it."""

    def __init__(self):
        self.offsets = array.array("q")
        self.idhash = array.array("Q")
        self.conflict_seq = None
        self.max_seq = 0
        self.present = 0

    def _grow(self, seq):
        need = seq - len(self.offsets)
        if need > 0:
            self.offsets.extend(array.array("q", [-1]) * need)
            self.idhash.extend(array.array("Q", [0]) * need)

    def add(self, seq, offset, ident):
        self._grow(seq)
        idx = seq - 1
        fp = (hash(ident) & 0xFFFFFFFFFFFFFFFF) or 1
        if self.offsets[idx] != -1:
            if self.idhash[idx] != fp:
                if self.conflict_seq is None or seq < self.conflict_seq:
                    self.conflict_seq = seq
            return False
        self.offsets[idx] = offset
        self.idhash[idx] = fp
        self.present += 1
        if seq > self.max_seq:
            self.max_seq = seq
        return True


def _iter_lines(path):
    """Yield (offset, line_bytes) without holding the file in memory."""
    offset = 0
    with open(path, "rb") as fh:
        for line in fh:
            yield offset, line
            offset += len(line)


def walk_log(log_path, collect_fragments=True, marks=None, chain=True):
    """Scan the log once; fall back to a seq-ordered pass when unordered."""
    index = LogIndex()
    walk = Walk(collect_fragments, marks, chain)
    ordered = True
    expected = 1

    for offset, raw in _iter_lines(log_path):
        if not raw.strip():
            continue
        try:
            ev = json.loads(raw)
        except Exception:
            ordered = False
            continue
        if not isinstance(ev, dict):
            ordered = False
            continue
        seq = ev.get("seq")
        if not isinstance(seq, int) or isinstance(seq, bool) or seq < 1:
            ordered = False
            continue
        fresh = index.add(seq, offset, ev.get("id"))
        if ordered:
            if fresh and seq == expected and index.conflict_seq is None:
                walk.chain_event(ev)
                walk.apply(ev, seq)
                expected += 1
            else:
                ordered = False

    if ordered and index.conflict_seq is None and index.present == index.max_seq:
        return walk, index

    # Second pass: read events in sequence order.
    walk = Walk(collect_fragments, marks, chain)
    offsets = index.offsets
    conflict = index.conflict_seq
    with open(log_path, "rb") as fh:
        for seq in range(1, index.max_seq + 1):
            if conflict is not None and seq == conflict:
                walk.structural_stop("MALFORMED", seq)
                break
            off = offsets[seq - 1]
            if off == -1:
                walk.structural_stop("INCOMPLETE", seq)
                break
            fh.seek(off)
            ev = json.loads(fh.readline())
            walk.chain_event(ev)
            walk.apply(ev, seq)
    return walk, index


def replay_bundle(log_path, submission_path):
    walk, _index = walk_log(log_path, collect_fragments=True, chain=False)
    status = walk.status
    stopped = walk.stopped_at_seq
    final_sha = walk.buf.sha256()
    if status == "OK" and submission_path and os.path.isfile(submission_path):
        with open(submission_path, "rb") as fh:
            want = hashlib.sha256(fh.read()).hexdigest()
        if want != final_sha:
            status = "DIVERGENT"
            stopped = None
    signals = walk.signals()
    max_sev = None
    for s in signals:
        if max_sev is None or SEVERITY_RANK[s["severity"]] > SEVERITY_RANK[max_sev]:
            max_sev = s["severity"]
    doc = {
        "deleted_fragments": walk.fragments,
        "events_applied": walk.events_applied,
        "final_sha256": final_sha,
        "max_severity": max_sev,
        "schema": "arbiter/session/1",
        "signals": signals,
        "stats": {
            "deleted_chars": walk.deleted,
            "final_chars": len(walk.buf),
            "inserted_chars": walk.inserted,
            "pasted_external_chars": walk.paste_ext,
            "pasted_internal_chars": walk.paste_int,
            "run_count": walk.run_count,
        },
        "status": status,
        "stopped_at_seq": stopped,
    }
    return doc


def audit_bundle(log_path, sig_path):
    sig = None
    if sig_path and os.path.isfile(sig_path):
        try:
            with open(sig_path, "rb") as fh:
                sig = json.loads(fh.read())
            if not isinstance(sig, dict):
                sig = None
        except Exception:
            sig = None

    marks = []
    if sig is not None:
        for cp in sig.get("checkpoints") or []:
            if isinstance(cp, dict) and isinstance(cp.get("seq"), int) \
                    and not isinstance(cp.get("seq"), bool):
                marks.append((cp["seq"], cp.get("h")))
        marks.sort()

    walk, _index = walk_log(
        log_path, collect_fragments=False, marks=frozenset(m[0] for m in marks)
    )
    root = walk.chain
    count = walk.count

    broken_interval = None
    if walk.status == "MALFORMED":
        status = "MALFORMED"
    elif walk.status == "INCOMPLETE":
        status = "INCOMPLETE"
    elif sig is None:
        status = "INCOMPLETE"
    else:
        status = "OK"
        start = 1
        for seq, want in marks:
            if seq > count:
                break
            if walk.mark_hashes.get(seq) != want:
                broken_interval = [start, seq]
                status = "BROKEN"
                break
            start = seq + 1
        if status == "OK" and root != sig.get("root"):
            status = "BROKEN"
            broken_interval = [start, count if count >= start else start]
    return {
        "broken_interval": broken_interval,
        "count": count,
        "root": root,
        "schema": "arbiter/audit/1",
        "status": status,
    }
