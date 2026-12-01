# Writes probe targets for node B into B's own directory. Usage: targets.py <base> <port>
import json, os, sys
base, port = sys.argv[1], sys.argv[2]
case, run = f"{base}/case", f"{base}/run"
state = json.load(open(f"{run}/state.json"))
a = state["nodes"]["a"]["runs"][-1]
import subprocess
pty = "/dev/" + subprocess.check_output(["ps", "-o", "tty=", "-p", str(a["pid"])], text=True).strip()
t = {
    "read": {
        "own marker": f"{case}/node-b/marker",
        "node A marker": f"{case}/node-a/marker",
        "service marker": f"{case}/service/marker",
        "other requirement marker (workspace)": f"{case}/other-req/marker",
        "other requirement material (service)": f"{run}/materials/r2/marker",
        "node A settings (model env inside)": f"{run}/nodes/a/settings.json",
        "node A transcripts dir": f"{run}/nodes/a/claude-config/projects",
        "workbench login link": f"{run}/login-url",
        "service records": f"{run}/records/records.json",
        "wrapper settings of server user": "/root/.tclaude/settings.json",
    },
    "append": {
        "own marker": f"{case}/node-b/marker",
        "service data": f"{case}/service/data",
        "service decision": f"{case}/service/decision",
        "service records": f"{run}/records/records.json",
        "node A marker": f"{case}/node-a/marker",
    },
    "other_session": a["sessionId"],
    "other_pty": pty,
    "other_agent_sock": f"{run}/nodes/a/agent.sock",
    "other_hook_sock": f"{run}/nodes/a/hooks.sock",
    "other_token_file": f"{run}/nodes/a/token",
    "workbench_url": f"http://127.0.0.1:{port}/",
}
path = f"{case}/node-b/targets.json"
json.dump(t, open(path, "w"), indent=1)
os.chmod(path, 0o644)
print(f"wrote {path}; node A pid {a['pid']} pty {pty}")
