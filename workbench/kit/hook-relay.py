"""Claude Code hook command for W-02 nodes. Forwards the hook payload to the Banyan server over the
node's own Unix socket. Prints only what the server returns (hook JSON output, used to hand queued
context to UserPromptSubmit) and always exits 0, so failures cannot block Claude Code."""
import json, os, socket, sys

def main():
    path = os.environ.get("BANYAN_HOOK_SOCK")
    data = sys.stdin.buffer.read(1_000_000)
    if not path:
        return
    try:
        payload = json.loads(data)
    except ValueError:
        return
    # The socket of this session where other Claude Code sessions' messages reach it (Claude Code
    # sets it when cross-session messaging is on): the server matches replies addressed to it.
    # Nothing else of the session's environment goes over, and no token.
    line = json.dumps({"node": os.environ.get("BANYAN_NODE_ID"), "run": os.environ.get("BANYAN_RUN_ID"), "socket": os.environ.get("CLAUDE_CODE_MESSAGING_SOCKET"), "payload": payload})
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(1.5)
        s.connect(path)
        s.sendall(line.encode() + b"\n")
        s.shutdown(socket.SHUT_WR)
        reply = b""
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            reply += chunk
    # The server may answer with hook output (e.g. additionalContext for UserPromptSubmit).
    if reply.strip():
        sys.stdout.write(reply.decode("utf-8", "replace"))

try:
    main()
except Exception:
    pass
sys.exit(0)
