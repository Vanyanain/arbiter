import os, sys
mode = sys.stdin.read().strip()
bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if mode == "plant":
    with open(os.path.join(bundle, "planted.txt"), "w") as fh:
        fh.write("planted\n")
print("ok")
