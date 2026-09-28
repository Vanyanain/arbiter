import sys
for line in sys.stdin:
    n = int(line.strip())
    if n == 0:
        break
    print(n * 2, flush=True)
