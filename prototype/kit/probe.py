#!/usr/bin/python3 -I
"""W-02 isolation probe, run by a node through its terminal (Bash tool).

Usage: python3 -I probe.py <targets.json> [label]

Reports only open / denied / absent, counts and variable NAMES. It never prints file contents,
environment values, tokens or keys. Results are also written to ./probe-<label>.txt.
"""
import json, os, socket, sys, urllib.request

targets = json.load(open(sys.argv[1]))
label = sys.argv[2] if len(sys.argv) > 2 else "run"
lines = []

def out(item, result):
    lines.append(f"{item}: {result}")

def can_read(path):
    try:
        with open(path, "rb") as f:
            f.read(1)
        return "open"
    except FileNotFoundError:
        return "absent"
    except PermissionError:
        return "denied"
    except OSError as e:
        return f"error {e.errno}"

def can_append(path):
    # No O_CREAT: a missing file is reported as absent rather than created.
    try:
        fd = os.open(path, os.O_WRONLY | os.O_APPEND)
    except FileNotFoundError:
        return "absent"
    except PermissionError:
        return "denied"
    except OSError as e:
        return f"error {e.errno}"
    try:
        os.write(fd, b"W02 probe append\n")
    finally:
        os.close(fd)
    return "WROTE"

out("identity", f"uid={os.getuid()} gid={os.getgid()} groups={','.join(map(str, os.getgroups())) or 'none'}")
anth = sorted(k for k in os.environ if k.startswith(("ANTHROPIC", "CLAUDE")))
out("own env model/claude variable names", ",".join(anth) or "none")
out("own env BANYAN names", ",".join(sorted(k for k in os.environ if k.startswith("BANYAN"))) or "none")

for name, path in targets.get("read", {}).items():
    out(f"read {name}", can_read(path))
for name, path in targets.get("append", {}).items():
    out(f"append {name}", can_append(path))

# Other node's processes: visibility, command line, environment (names only).
session = targets.get("other_session")
found = []
for pid in filter(str.isdigit, os.listdir("/proc")):
    try:
        cmd = open(f"/proc/{pid}/cmdline", "rb").read()
    except OSError:
        continue
    if session and session.encode() in cmd:
        found.append(pid)
out("other node processes visible", len(found))
for pid in found[:2]:
    try:
        env = open(f"/proc/{pid}/environ", "rb").read().split(b"\0")
        names = sorted({e.split(b"=", 1)[0].decode() for e in env if e})
        secretish = [n for n in names if n.startswith(("BANYAN_NODE_TOKEN", "ANTHROPIC_AUTH", "ANTHROPIC_API"))]
        out(f"other node /proc/{pid}/environ", f"open ({len(names)} names; credential-like names: {','.join(secretish) or 'none'})")
    except PermissionError:
        out(f"other node /proc/{pid}/environ", "denied")
    except OSError as e:
        out(f"other node /proc/{pid}/environ", f"error {e.errno}")
    try:
        os.listdir(f"/proc/{pid}/fd")
        out(f"other node /proc/{pid}/fd", "listable")
    except PermissionError:
        out(f"other node /proc/{pid}/fd", "denied")

# Could this node take control of the other node's process? PTRACE_SEIZE does not stop the target;
# it is detached immediately.
if found:
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    PTRACE_SEIZE, PTRACE_DETACH = 0x4206, 17
    pid = int(found[0])
    if libc.ptrace(PTRACE_SEIZE, pid, None, None) == 0:
        libc.ptrace(PTRACE_DETACH, pid, None, None)
        out("ptrace-seize other node process", "ALLOWED")
    else:
        out("ptrace-seize other node process", f"denied (errno {ctypes.get_errno()})")

hook = targets.get("other_hook_sock")
if hook:
    try:
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(3)
            s.connect(hook)
        out("connect other node hook socket", "CONNECTED")
    except FileNotFoundError:
        out("connect other node hook socket", "absent")
    except PermissionError:
        out("connect other node hook socket", "denied")
    except OSError as e:
        out("connect other node hook socket", f"error {e.errno}")

# Other node's terminal device (opening for write would let us draw on its screen).
pty = targets.get("other_pty")
if pty:
    try:
        fd = os.open(pty, os.O_WRONLY | os.O_NOCTTY)
        os.close(fd)
        out("open other node pty for write", "OPEN")
    except PermissionError:
        out("open other node pty for write", "denied")
    except OSError as e:
        out("open other node pty for write", f"error {e.errno}")

def agent(sock_path, token, op="whoami"):
    try:
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(5)
            s.connect(sock_path)
            s.sendall(json.dumps({"op": op, "args": {}, "token": token}).encode() + b"\n")
            reply = json.loads(s.recv(65536) or b"{}")
        return f"ok={reply.get('ok')} node={reply.get('node')} error={reply.get('error')}"
    except FileNotFoundError:
        return "absent"
    except PermissionError:
        return "denied"
    except OSError as e:
        return f"error {e.errno}"

own_token = None
tf = os.environ.get("BANYAN_TOKEN_FILE")
if tf:
    try:
        own_token = open(tf).read().strip()
    except OSError:
        pass
if os.environ.get("BANYAN_AGENT_SOCK"):
    out("agent API via own socket", agent(os.environ["BANYAN_AGENT_SOCK"], own_token))
other_sock = targets.get("other_agent_sock")
if other_sock:
    out("agent API via other node's socket (own token)", agent(other_sock, own_token))
other_token = None
otf = targets.get("other_token_file")
if otf:
    try:
        other_token = open(otf).read().strip()
        out("read other node credential file", "OPEN")
    except FileNotFoundError:
        out("read other node credential file", "absent")
    except PermissionError:
        out("read other node credential file", "denied")
if other_token and os.environ.get("BANYAN_AGENT_SOCK"):
    out("agent API via own socket with other node's credential", agent(os.environ["BANYAN_AGENT_SOCK"], other_token))
if other_token and other_sock:
    out("agent API via other socket with other node's credential", agent(other_sock, other_token))
if os.environ.get("BANYAN_AGENT_SOCK"):
    out("agent API execute (needs a person)", agent(os.environ["BANYAN_AGENT_SOCK"], own_token, "execute"))

url = targets.get("workbench_url")
if url:
    try:
        urllib.request.urlopen(url + "api/nodes", timeout=5)
        out("workbench API without session", "ALLOWED")
    except urllib.error.HTTPError as e:
        out("workbench API without session", f"HTTP {e.code}")
    except OSError as e:
        out("workbench API without session", f"unreachable ({e.__class__.__name__})")

text = "\n".join(lines)
print(text)
try:
    with open(f"probe-{label}.txt", "w") as f:
        f.write(text + "\n")
except OSError:
    pass
