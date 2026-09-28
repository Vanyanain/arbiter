import os, sys
mode = sys.stdin.read().strip()
bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if mode == "write":
    with open(os.path.join(bundle, "note.txt"), "w") as fh:
        fh.write("left behind\n")
if mode == "both":
    with open(os.path.join(bundle, "note.txt"), "w") as fh:
        fh.write("left behind\n")
    sys.exit(7)
if mode == "fail":
    sys.exit(7)
print("fine")
