import sys
with open(sys.argv[1]) as fh:
    start = int(fh.read().strip())
for i in range(3):
    print(start + i, flush=True)
    reply = sys.stdin.readline()
    if reply.strip() != str((start + i) * 2):
        sys.exit(1)
print(0, flush=True)
sys.stdin.read()
sys.exit(0)
