import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from arbiter.main import main  # noqa: E402

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.stderr.write("arbiter: fatal: %r\n" % (exc,))
        sys.exit(2)
