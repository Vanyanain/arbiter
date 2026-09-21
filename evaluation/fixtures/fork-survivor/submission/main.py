import os, sys, time
mode = sys.stdin.read().strip()
if mode == "orphan":
    if os.fork() == 0:
        time.sleep(30)
        os._exit(0)
    sys.stdout.write("ok\n")
    sys.stdout.flush()
else:
    for _ in range(3):
        if os.fork() == 0:
            while True:
                pass
    while True:
        pass
