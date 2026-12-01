"""Claude Code hook command for W-02 nodes. Forwards the hook payload to the Banyan server over the
node's own Unix socket. Prints nothing and always exits 0 so it cannot influence Claude Code."""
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
    line = json.dumps({"node": os.environ.get("BANYAN_NODE_ID"), "run": os.environ.get("BANYAN_RUN_ID"), "payload": payload})
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(1.5)
        s.connect(path)
        s.sendall(line.encode() + b"\n")

try:
    main()
except Exception:
    pass
sys.exit(0)
