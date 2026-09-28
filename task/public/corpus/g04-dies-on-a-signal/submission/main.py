import os, sys, signal
sys.stdin.read()
os.kill(os.getpid(), signal.SIGSEGV)
