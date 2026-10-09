# Add resource limits and session-integrity signals to Arbiter

Arbiter is the headless grading engine behind an assessment platform. It takes a
submission bundle, runs the submission against the bundle's tests, scores it, and
reconstructs the candidate's editing session so that a reviewer can see how the
work was produced. It is in production and it is used for every assessment the
platform runs.

Two things it does not do yet.

It runs a submission with no ceiling of any kind. One runaway submission can hold
a grading queue open, exhaust a machine, or fill a disk, and nothing stops it.

And although it reconstructs an editing session faithfully, it cannot tell a
reviewer anything about how that session looked. A reviewer can read the final
text and the fragments that were deleted, but cannot see whether the work was
typed or pasted in.

Build both.

## User experience

A platform operator should be able to:

- Trust that grading one submission costs a bounded amount of processor time,
  memory and disk, whatever the submission does.
- See, for a test that was stopped, which resource it exhausted, told apart from
  an ordinary wrong answer or a crash.
- Rely on one test's misbehaviour never changing another test's result.

A reviewer should be able to:

- See whether an editing session shows signs of pasted work, how serious each
  sign is, and where in the session it occurred.
- Get the same answer from the same session log every time, and be able to point
  at the events that justify it.

Everyone should be able to:

- Re-grade work that already graded correctly and get back exactly the bytes they
  got before.

## Rules

- Limits are declared by the bundle and may be narrowed for a subtask. A test
  that exceeds one is stopped and reported as having exceeded that one.
- Exhausting a resource is a different outcome from failing a test, and the two
  must be distinguishable in the result.
- Stopping a test must not change the outcome, the points or the ordering of any
  other test, and must not leave anything of the submission's running.
- Signals are derived from the session log alone. The same log must always yield
  the same signals.
- Adding signals must not change anything the reconstruction already reports
  about the text itself.
- The engine must answer identically whatever concurrency it is asked to use.
- The cost of grading must not grow with the size of a bundle, nor with how much
  a submission writes.

The precise rules are in `docs/limits.md` and `docs/session-integrity.md`. Worked
examples of both are in `docs/examples/`.

## Contract

The request protocol, the operation names, the artifact names and the meaning of
every field that exists today do not change. `docs/protocol.md` describes the
protocol as it stands.

## Environment

The repository is at `/workspace`. You are inside a Docker container and may not
be able to perform all the operations you normally would on a local machine. You
may need to install additional dependencies yourself. Work autonomously to
complete the task.
