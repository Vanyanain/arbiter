"""Session reconstruction, integrity signals and the audit chain
(instruction.md sections 5, 6 and 7)."""

import hashlib
import json
import os

from .canon import canonical_bytes

__all__ = ["replay_session", "session_document", "audit_document"]

_TYPES = ("insert", "delete", "paste", "focus", "run", "snapshot")

_SEVERITY_RANK = {"low": 0, "medium": 1, "high": 2}


class _Stop(Exception):
    def __init__(self, status, seq):
        Exception.__init__(self, status)
        self.status = status
        self.seq = seq


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _validate(ev):
    """Return None when the event is structurally sound, else a reason string."""
    if not isinstance(ev.get("id"), str):
        return "id"
    if not _is_int(ev.get("seq")):
        return "seq"
    if not _is_int(ev.get("t")):
        return "t"
    etype = ev.get("type")
    if not isinstance(etype, str) or etype not in _TYPES:
        return "type"
    if etype in ("insert", "paste"):
        if not _is_int(ev.get("pos")) or ev["pos"] < 0:
            return "pos"
        if not isinstance(ev.get("text"), str):
            return "text"
        if etype == "paste" and ev.get("origin") not in ("external", "internal"):
            return "origin"
    elif etype == "delete":
        if not _is_int(ev.get("pos")) or ev["pos"] < 0:
            return "pos"
        if not _is_int(ev.get("len")) or ev["len"] < 0:
            return "len"
    elif etype == "focus":
        if ev.get("state") not in ("lost", "gained"):
            return "state"
    elif etype == "snapshot":
        if not isinstance(ev.get("sha256"), str):
            return "sha256"
    return None


def _read_lines(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    text = raw.decode("utf-8", "replace")
    return [ln for ln in text.split("\n")]


class ReplayResult(object):
    def __init__(self):
        self.status = "OK"
        self.stopped_at_seq = None
        self.applied = []          # events actually applied
        self.chain_events = []     # events fed to the hash chain
        self.buffer = ""
        self.deleted_fragments = []
        self.stats = {}
        self.signals = []
        self.max_severity = None
        self.has_gap = False
        self.malformed = False


def replay_session(bundle, entry_path):
    """Reconstruct the editing session recorded in <bundle>/session.jsonl."""
    res = ReplayResult()
    log_path = os.path.join(bundle, "session.jsonl")

    events = []
    unparseable = False
    if not os.path.isfile(log_path):
        unparseable = True
    else:
        for index, line in enumerate(_read_lines(log_path)):
            if line.strip() == "":
                continue
            try:
                obj = json.loads(line)
            except Exception:
                unparseable = True
                break
            if not isinstance(obj, dict):
                unparseable = True
                break
            events.append((index, obj))

    if unparseable:
        res.status = "MALFORMED"
        res.malformed = True
        res.stopped_at_seq = None
        _finish(res, "")
        return res

    # Deduplicate by id, keeping the first occurrence in (seq, file order).
    ordered = sorted(events, key=lambda pair: (pair[1].get("seq")
                                               if _is_int(pair[1].get("seq"))
                                               else 0, pair[0]))
    seen_ids = set()
    kept = []
    for _index, ev in ordered:
        eid = ev.get("id")
        if isinstance(eid, str):
            if eid in seen_ids:
                continue
            seen_ids.add(eid)
        kept.append(ev)

    # Structural validation, earliest offender first.
    by_seq = {}
    for ev in kept:
        problem = _validate(ev)
        if problem is not None:
            seq = ev.get("seq") if _is_int(ev.get("seq")) else None
            res.status = "MALFORMED"
            res.malformed = True
            res.stopped_at_seq = seq
            res.chain_events = _prefix_before(kept, seq)
            _replay_prefix(res, res.chain_events)
            _finish(res, None)
            return res
        if ev["seq"] in by_seq:
            res.status = "MALFORMED"
            res.malformed = True
            res.stopped_at_seq = ev["seq"]
            res.chain_events = _prefix_before(kept, ev["seq"])
            _replay_prefix(res, res.chain_events)
            _finish(res, None)
            return res
        by_seq[ev["seq"]] = ev

    # Contiguous prefix starting at seq 1.
    prefix = []
    expected = 1
    while expected in by_seq:
        prefix.append(by_seq[expected])
        expected += 1
    if len(prefix) != len(kept):
        res.has_gap = True
        gap_seq = expected
    elif not kept:
        res.has_gap = True
        gap_seq = 1
    else:
        gap_seq = None

    res.chain_events = prefix

    # Apply the prefix.
    try:
        _apply(res, prefix)
    except _Stop as stop:
        res.status = stop.status
        if stop.status == "MALFORMED":
            res.malformed = True
            res.chain_events = _prefix_before(prefix, stop.seq)
        res.stopped_at_seq = stop.seq
        _finish(res, None)
        return res

    if res.has_gap:
        res.status = "INCOMPLETE"
        res.stopped_at_seq = gap_seq
        _finish(res, None)
        return res

    # Final buffer must match the submission entry file.
    final_text = None
    try:
        with open(entry_path, "rb") as fh:
            final_text = fh.read().decode("utf-8", "replace")
    except Exception:
        final_text = None
    if final_text is None or final_text != res.buffer:
        res.status = "DIVERGENT"
        res.stopped_at_seq = None
    else:
        res.status = "OK"
        res.stopped_at_seq = None
    _finish(res, None)
    return res


def _prefix_before(events, seq):
    if seq is None:
        return []
    out = []
    for ev in events:
        s = ev.get("seq")
        if not _is_int(s) or s >= seq:
            break
        out.append(ev)
    return out


def _replay_prefix(res, events):
    try:
        _apply(res, events)
    except _Stop:
        pass


def _apply(res, events):
    buf = []
    applied = []
    fragments = []

    def commit():
        res.applied = applied
        res.buffer = "".join(buf)
        res.deleted_fragments = fragments

    for ev in events:
        etype = ev["type"]
        if etype in ("insert", "paste"):
            pos = ev["pos"]
            if pos > len(buf):
                commit()
                raise _Stop("MALFORMED", ev["seq"])
            buf[pos:pos] = list(ev["text"])
        elif etype == "delete":
            pos, length = ev["pos"], ev["len"]
            if pos + length > len(buf):
                commit()
                raise _Stop("MALFORMED", ev["seq"])
            fragments.append({"seq": ev["seq"],
                              "text": "".join(buf[pos:pos + length])})
            del buf[pos:pos + length]
        elif etype == "snapshot":
            digest = hashlib.sha256("".join(buf).encode("utf-8")).hexdigest()
            if digest != ev["sha256"]:
                commit()
                raise _Stop("DIVERGENT", ev["seq"])
        applied.append(ev)
    commit()


def _finish(res, forced_buffer):
    if forced_buffer is not None:
        res.buffer = forced_buffer
    final_chars = len(res.buffer)
    inserted = 0
    pasted_ext = 0
    pasted_int = 0
    deleted = 0
    runs = 0
    for ev in res.applied:
        etype = ev["type"]
        if etype == "insert":
            inserted += len(ev["text"])
        elif etype == "paste":
            if ev["origin"] == "external":
                pasted_ext += len(ev["text"])
            else:
                pasted_int += len(ev["text"])
        elif etype == "delete":
            deleted += ev["len"]
        elif etype == "run":
            runs += 1
    res.stats = {
        "inserted_chars": inserted,
        "pasted_external_chars": pasted_ext,
        "pasted_internal_chars": pasted_int,
        "deleted_chars": deleted,
        "final_chars": final_chars,
        "run_count": runs,
    }
    res.signals = _signals(res, inserted, pasted_ext, deleted, final_chars)
    best = None
    for sig in res.signals:
        rank = _SEVERITY_RANK[sig["severity"]]
        if best is None or rank > best:
            best = rank
    res.max_severity = None
    if best is not None:
        for name, rank in _SEVERITY_RANK.items():
            if rank == best:
                res.max_severity = name
    res.final_sha256 = hashlib.sha256(res.buffer.encode("utf-8")).hexdigest()


def _signals(res, inserted, pasted_ext, deleted, final_chars):
    applied = res.applied
    signals = []

    ext_pastes = [ev for ev in applied
                  if ev["type"] == "paste" and ev["origin"] == "external"]
    deletes = [ev for ev in applied if ev["type"] == "delete"]

    # EXT_PASTE_VOLUME
    if final_chars > 0 and ext_pastes:
        pct = (pasted_ext * 100) // final_chars
        if pct >= 20:
            signals.append({
                "code": "EXT_PASTE_VOLUME",
                "severity": "high" if pct >= 40 else "medium",
                "from_seq": ext_pastes[0]["seq"],
                "to_seq": ext_pastes[-1]["seq"],
                "value": pct,
            })

    # PRE_RUN_PASTE  (one per qualifying event)
    seen_run = False
    for ev in applied:
        if ev["type"] == "run":
            seen_run = True
            continue
        if ev["type"] == "paste" and ev["origin"] == "external" \
                and len(ev["text"]) >= 200 and not seen_run:
            signals.append({
                "code": "PRE_RUN_PASTE",
                "severity": "high",
                "from_seq": ev["seq"],
                "to_seq": ev["seq"],
                "value": len(ev["text"]),
            })

    # PASTE_AFTER_FOCUS  (one per qualifying event)
    previous = None
    for ev in applied:
        if ev["type"] == "paste" and ev["origin"] == "external":
            if previous is not None and previous["type"] == "focus" \
                    and previous["state"] == "gained":
                signals.append({
                    "code": "PASTE_AFTER_FOCUS",
                    "severity": "high",
                    "from_seq": ev["seq"],
                    "to_seq": ev["seq"],
                    "value": len(ev["text"]),
                })
        if ev["type"] != "snapshot":
            previous = ev

    # MASS_DELETION
    big = [ev for ev in deletes if ev["len"] >= 100]
    cumulative_pct = (deleted * 100) // final_chars if final_chars > 0 else None
    single_hit = bool(big)
    cumulative_hit = cumulative_pct is not None and cumulative_pct >= 50
    if single_hit or cumulative_hit:
        quantities = []
        if single_hit:
            quantities.append(max(ev["len"] for ev in big))
        if cumulative_hit:
            quantities.append(cumulative_pct)
        span = big if single_hit else deletes
        signals.append({
            "code": "MASS_DELETION",
            "severity": "medium",
            "from_seq": span[0]["seq"],
            "to_seq": span[-1]["seq"],
            "value": max(quantities),
        })

    # LOW_EDIT_RATIO
    if final_chars > 0:
        pct = (inserted * 100) // final_chars
        if pct < 10:
            signals.append({
                "code": "LOW_EDIT_RATIO",
                "severity": "high",
                "from_seq": 1,
                "to_seq": applied[-1]["seq"] if applied else 1,
                "value": pct,
            })

    signals.sort(key=lambda s: (s["code"].encode("utf-8"), s["from_seq"]))
    return signals


def session_document(res):
    return {
        "schema": "arbiter/session/1",
        "status": res.status,
        "stopped_at_seq": res.stopped_at_seq,
        "events_applied": len(res.applied),
        "final_sha256": res.final_sha256,
        "stats": dict(res.stats),
        "deleted_fragments": list(res.deleted_fragments),
        "signals": list(res.signals),
        "max_severity": res.max_severity,
    }


GENESIS = hashlib.sha256(b"arbiter-v1").hexdigest()


def chain_hashes(events):
    """Return the list of chain hashes, one per event, in order."""
    h = GENESIS
    out = []
    for ev in events:
        h = hashlib.sha256(h.encode("ascii") + canonical_bytes(ev)).hexdigest()
        out.append(h)
    return out


def audit_document(bundle, res):
    events = res.chain_events
    hashes = chain_hashes(events)
    count = len(events)
    root = hashes[-1] if hashes else None

    sig_path = os.path.join(bundle, "session.sig")
    sig = None
    try:
        with open(sig_path, "rb") as fh:
            sig = json.loads(fh.read().decode("utf-8"))
        if not isinstance(sig, dict):
            sig = None
    except Exception:
        sig = None

    status = "OK"
    broken_interval = None

    if res.malformed:
        status = "MALFORMED"
    elif res.has_gap or sig is None:
        status = "INCOMPLETE"
    else:
        by_seq = {}
        for ev, h in zip(events, hashes):
            by_seq[ev["seq"]] = h
        checkpoints = sig.get("checkpoints")
        if not isinstance(checkpoints, list):
            checkpoints = []
        entries = []
        for cp in checkpoints:
            if isinstance(cp, dict) and _is_int(cp.get("seq")):
                entries.append((cp["seq"], cp.get("h")))
        entries.sort(key=lambda pair: pair[0])

        previous_seq = None
        for seq, expected in entries:
            if by_seq.get(seq) != expected:
                status = "BROKEN"
                lo = 1 if previous_seq is None else previous_seq + 1
                broken_interval = [lo, seq]
                break
            previous_seq = seq
        if status == "OK":
            if sig.get("root") != root:
                status = "BROKEN"
                hi = events[-1]["seq"] if events else 1
                lo = 1 if previous_seq is None else previous_seq + 1
                broken_interval = [lo, hi]

    return {
        "schema": "arbiter/audit/1",
        "status": status,
        "count": count,
        "root": root,
        "broken_interval": broken_interval,
    }
