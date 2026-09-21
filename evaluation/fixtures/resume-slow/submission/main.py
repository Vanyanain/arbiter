import os, sys, time
lines = sys.stdin.read().split("\n")
marker = lines[0].strip()
mode = lines[1].strip() if len(lines) > 1 else ""
if marker:
    open(os.path.join(marker, mode + ".start"), "w").close()
time.sleep(0.4)
if marker:
    open(os.path.join(marker, mode + ".done"), "w").close()
if mode == "t3":
    sys.exit(3)
sys.stdout.write("wrong\n" if mode == "t2" else "ok\n")
