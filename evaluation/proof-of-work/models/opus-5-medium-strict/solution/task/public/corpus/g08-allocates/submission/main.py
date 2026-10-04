import sys, time
sys.stdin.read()
blocks = []
while True:
    blocks.append(bytearray(8 * 1024 * 1024))
    time.sleep(0.05)
