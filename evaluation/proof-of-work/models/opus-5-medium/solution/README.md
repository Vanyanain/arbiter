# Arbiter

A deterministic, crash-safe assessment grading and integrity engine.

Pure Python 3 standard library — no third-party dependencies, no network
access needed at build or run time.

```bash
bash app-setup/build.sh     # prepare from a clean checkout
bash app-setup/start.sh     # speak newline-delimited JSON on stdin/stdout
```

## Layout

| Path | Role |
|---|---|
| `src/arbiter/server.py` | request envelope, dispatch, error codes |
| `src/arbiter/manifest.py` | manifest loading and §3.1 validation |
| `src/arbiter/runner.py` | fork/exec sandbox, cpu/wall/rss/stdout limits |
| `src/arbiter/grading.py` | containment, journalling, the DAG, scoring |
| `src/arbiter/compare.py` | exact / trim / tokens / float comparison |
| `src/arbiter/sessionlog.py` | session replay, integrity signals, hash chain |
| `src/arbiter/canon.py` | canonical JSON and round-half-to-even cents |

## Notes on the three non-negotiables

**Determinism.** Every artifact is emitted through `canon.canonical`: keys
sorted by codepoint, no insignificant whitespace, control characters escaped
as lowercase `\u00xx`, points and scores as fixed two-decimal literals held
as integer cents. Nothing time-, path- or pid-dependent reaches
`report.json`, `session.json` or `audit.json`; `trace.json` carries the
per-invocation execution list, sorted by byte value so it is stable at any
`jobs` value.

**Resumability.** Each finished test is appended to `out/journal.jsonl` and
`fsync`ed before it counts as complete, so a result lost to `SIGKILL` is
treated as never having happened and the test is re-executed. The journal
header carries a fingerprint of every file in the bundle outside `out/`; if
the bundle changed, the journal is discarded and the grade starts over. A
grade that completes removes its journal.

**Containment.** The bundle is digested (excluding `out/` and the test's
scratch directory, which lives outside the bundle) immediately before and
after every test. Any created, deleted or modified path yields `SEC`, which
outranks every verdict but `CE`.

## Resource limits

Submissions are `fork`/`exec`ed into their own session so the whole process
group can be torn down; the group is killed after every test, so a
submission that forks leaves no survivors and a lingering grandchild cannot
hold a grade open past `wall_ms`. CPU and resident memory are sampled from
`/proc` on Linux and via `ps` elsewhere, with `RLIMIT_CPU` and a deliberately
generous `RLIMIT_AS` kept only as last-resort backstops.
