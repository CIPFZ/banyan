"""W-02 configuration 3: bind a local connection to a node through the kernel's peer credentials.

Server (run as the service identity):
  python3 -I peer_identity.py serve <socket> <node>=<pid> [<node>=<pid> ...]
Client (run from inside a node, e.g. through its Bash tool):
  python3 -I peer_identity.py ask <socket> [--claim NODE] [--detach]

The server takes SO_PEERCRED (pid, uid) of each connection and walks /proc/<pid>/stat parent links
up to a registered node process whose start time still matches the one recorded at registration.
A client that has lost its ancestry (e.g. a detached grandchild re-parented to init), or a recorded
PID that now belongs to a different process, is refused. Whatever the client claims is ignored.
Only identities and results are printed.
"""
import json, os, socket, struct, sys

def stat(pid):
    raw = open(f"/proc/{pid}/stat").read()
    rest = raw[raw.rindex(")") + 2:].split()
    return int(rest[1]), int(rest[19])  # ppid, starttime (clock ticks since boot)

def serve(path, pairs):
    nodes = {}
    for pair in pairs:
        name, pid = pair.split("=")
        nodes[int(pid)] = (name, stat(int(pid))[1])
    if os.path.exists(path):
        os.unlink(path)
    srv = socket.socket(socket.AF_UNIX)
    srv.bind(path)
    os.chmod(path, 0o666)
    srv.listen(8)
    print(f"serving; registered {', '.join(f'{n}=pid {p}' for p, (n, _) in nodes.items())}", flush=True)
    while True:
        conn, _ = srv.accept()
        with conn:
            pid, uid, _gid = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            claim = json.loads(conn.recv(4096) or b"{}").get("claim")
            node, chain, cur = None, [], pid
            try:
                while cur > 1 and len(chain) < 64:
                    ppid, start = stat(cur)
                    chain.append(cur)
                    if cur in nodes:
                        name, recorded = nodes[cur]
                        node = name if start == recorded else None
                        if start != recorded:
                            chain.append("start-time mismatch")
                        break
                    cur = ppid
            except FileNotFoundError:
                chain.append("vanished")
            verdict = {"ok": node is not None, "node": node, "peer_pid": pid, "peer_uid": uid, "claim_ignored": claim, "depth": len(chain)}
            if node is None:
                verdict["error"] = "no verifiable ancestry to a registered node run"
            print(json.dumps(verdict), flush=True)
            conn.sendall(json.dumps(verdict).encode())

def ask(path, claim, detach):
    if detach:
        # Double fork + new session: the grandchild is re-parented away from the node's process tree.
        r, w = os.pipe()
        if os.fork() == 0:
            os.setsid()
            if os.fork() == 0:
                os.close(r)
                import time
                time.sleep(0.5)
                os.write(w, ask_once(path, claim).encode())
                os._exit(0)
            os._exit(0)
        os.close(w)
        os.wait()
        data = b""
        while chunk := os.read(r, 4096):
            data += chunk
        print("detached grandchild:", data.decode())
    else:
        print("direct child:", ask_once(path, claim))

def ask_once(path, claim):
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(5)
        s.connect(path)
        s.sendall(json.dumps({"claim": claim}).encode())
        return s.recv(4096).decode()

if __name__ == "__main__":
    if sys.argv[1] == "serve":
        serve(sys.argv[2], sys.argv[3:])
    else:
        args = sys.argv[3:]
        claim = args[args.index("--claim") + 1] if "--claim" in args else None
        ask(sys.argv[2], claim, "--detach" in args)
