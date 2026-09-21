# Protocol reference

A restatement of section 2 of `instruction.md`, for convenience while you work.
Where the two disagree, `instruction.md` is authoritative.

`app-setup/start.sh` launches a single long-lived process that speaks
newline-delimited JSON.

```text
stdin  -> one JSON request object per line
stdout -> exactly one JSON response object per line, in request order
stderr -> diagnostics only; never parsed
```

Stdout is flushed after every response and contains nothing else: no banners,
no logs, no progress output.

## Requests

| `op` | Fields | Effect |
|---|---|---|
| `ping` | — | Liveness check |
| `grade` | `bundle` (absolute path), `jobs` (integer 1–8, default 1) | Compile and run the submission; write `out/report.json` and `out/trace.json` |
| `replay` | `bundle` | Reconstruct the session; write `out/session.json` |
| `audit` | `bundle` | Verify the hash chain; write `out/audit.json` |
| `quit` | — | Respond, then exit with status `0` |

## Responses

```json
{"ok": true, "op": "grade", "verdict": "WA", "score": 62.50}
```

| `op` | Additional fields on success |
|---|---|
| `ping` | `"schema": "arbiter/1"` |
| `grade` | `verdict`, `score` |
| `replay` | `status`, `max_severity` |
| `audit` | `status`, `root` |
| `quit` | — |

On failure:

```json
{"ok": false, "op": "grade", "error": {"code": "E_ARGS"}}
```

| Code | Meaning |
|---|---|
| `E_OP` | Unknown or missing `op` |
| `E_ARGS` | Missing or out-of-range field (e.g. `jobs` = 0 or 9) |
| `E_BUNDLE` | `bundle` path missing or unreadable |
| `E_MANIFEST` | `manifest.json` absent, unparseable, or violating section 3.1 |

A failed request never terminates the process. The next request is still
served.

Process exit status: `0` after `quit`, `2` on a fatal error that prevents
serving requests at all.

## A session by hand

```console
$ printf '%s\n' '{"op":"ping"}' '{"op":"quit"}' | bash app-setup/start.sh
{"ok":true,"op":"ping","schema":"arbiter/1"}
{"ok":true,"op":"quit"}
```
