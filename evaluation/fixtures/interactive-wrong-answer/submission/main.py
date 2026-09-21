import sys
for line in sys.stdin:
    n = int(line.strip())
    if n == 0:
        break
    print(n * 2 + (1 if n >= 9 else 0), flush=True)
