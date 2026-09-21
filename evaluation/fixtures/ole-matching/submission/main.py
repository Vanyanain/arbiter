import sys
sys.stdin.read()
sys.stdout.write("y" * 1024)
sys.stdout.flush()
while True:
    sys.stdout.write("z" * 1024)
