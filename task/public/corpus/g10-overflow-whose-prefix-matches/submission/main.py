import sys
sys.stdin.read()
sys.stdout.write("m" * 1024)
sys.stdout.flush()
while True:
    sys.stdout.write("n" * 1024)
