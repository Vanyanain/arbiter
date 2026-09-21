import os, sys, time
mode = sys.stdin.read().strip()
if mode == "quiet":
    print("ok")
elif mode == "spin":
    x = 0
    for _ in range(1500000):
        x += 1
    print("ok")
elif mode == "flood":
    sys.stdout.write("x" * 2048)
elif mode == "sleep":
    time.sleep(0.35)
    print("ok")
elif mode == "hog":
    blocks = [bytearray(8 * 1024 * 1024) for _ in range(12)]
    time.sleep(0.25)
    print("ok")
