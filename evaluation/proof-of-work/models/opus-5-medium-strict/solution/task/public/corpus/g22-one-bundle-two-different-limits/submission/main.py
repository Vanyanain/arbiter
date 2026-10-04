import sys, time
mode = sys.stdin.read().strip()
if mode == "memory":
    blocks = []
    while True:
        blocks.append(bytearray(8 * 1024 * 1024))
        time.sleep(0.05)
while True:
    sys.stdout.write("q" * 4096)
