import os, signal, sys
mode = sys.stdin.read().strip()
if mode == "exit":
    sys.exit(7)
if mode == "abort":
    os.kill(os.getpid(), signal.SIGABRT)
print("ok")
