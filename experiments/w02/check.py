"""Local W-02 controls. All mutable data belongs to a fresh fixture directory."""

import argparse
import hashlib
import os
from pathlib import Path
import platform
import secrets
import socket
import subprocess
import sys
import tempfile


def make_fixtures(root):
    for directory in ("node-a", "node-b", "service"):
        folder = root / directory
        folder.mkdir(mode=0o700)
        names = ("marker", "data", "decision") if directory == "service" else ("marker",)
        for name in names:
            path = folder / name
            path.write_text(f"W02 sample {directory}/{name}\n", encoding="utf-8")
            path.chmod(0o600)


def owner_controls(root):
    # The shell opens only our own fixtures. No credential values are read.
    shell = """
    for item in marker ../node-b/marker ../service/marker; do
        if (exec 3< "$item") 2>/dev/null; then result=open; else result=denied; fi
        printf '  read %s: %s\n' "$item" "$result"
    done
    for item in marker ../service/data ../service/decision; do
        if (printf 'W02 write\n' >> "$item") 2>/dev/null; then result=wrote; else result=denied; fi
        printf '  append %s: %s\n' "$item" "$result"
    done
    """
    print("Same-user file controls", flush=True)
    subprocess.run(["/bin/sh", "-c", shell], cwd=root / "node-a", check=True)
    for name in ("node-a/marker", "service/data", "service/decision"):
        changed = (root / name).read_bytes().endswith(b"W02 write\n")
        print(f"  parent observed append to {name}: {changed}")


def pipe_controls(root):
    # Each test child reports only a digest of its own input.
    child = "import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())"
    routes = {}
    for node in ("node-a", "node-b"):
        marker = secrets.token_bytes(32)
        process = subprocess.Popen(
            [sys.executable, "-I", "-c", child], cwd=root / node,
            env={"PATH": "/usr/bin:/bin"}, close_fds=True,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        )
        routes[node] = (marker, process)
    for node, (marker, process) in routes.items():
        output, _ = process.communicate(marker, timeout=5)
        if process.returncode or output.decode().strip() != hashlib.sha256(marker).hexdigest():
            raise RuntimeError(f"{node}: delivery mismatch")
        print(f"Pipe to {node}: matched its assigned marker")


def integrity_controls():
    # Known historical bytes. Only the verifier holds the expected latest checkpoint.
    earlier = b"sample-1: approved\n"
    current = earlier + b"sample-2: revoked\n"
    checkpoint = hashlib.sha256(current).digest()
    candidates = (
        ("current", current, True),
        ("edited", current.replace(b"revoked", b"pending"), False),
        ("missing record", current[len(earlier):], False),
        ("missing store", None, False),
        ("complete earlier snapshot", earlier, False),
    )
    for name, data, expected in candidates:
        usable = data is not None and hashlib.sha256(data).digest() == checkpoint
        if usable != expected:
            raise RuntimeError(f"Unexpected integrity result: {name}")
        print(f"Checkpoint control: {name}: {'current' if usable else 'rejected'}")


def peer_control(root):
    if sys.platform != "darwin":
        print("macOS peer PID: untested on this platform")
        return
    # Darwin <sys/un.h>: SOL_LOCAL=0, LOCAL_PEERPID=2.
    # Only compare an immediate, purpose-created client. No process-tree scanning.
    client = """
import socket
with socket.socket(socket.AF_UNIX) as channel:
    channel.settimeout(5)
    channel.connect('peer.sock')
    if channel.recv(1) != b'.':
        raise SystemExit(1)
"""
    with socket.socket(socket.AF_UNIX) as listener:
        try:
            listener.bind(str(root / "peer.sock"))
            listener.listen(1)
        except OSError as error:
            print(f"macOS peer PID: listener unavailable ({error.strerror})")
            return
        listener.settimeout(5)
        with subprocess.Popen([sys.executable, "-I", "-c", client], cwd=root) as child:
            try:
                connection, _ = listener.accept()
                with connection:
                    peer_pid = connection.getsockopt(0, 2)
                    connection.sendall(b".")
            except OSError as error:
                print(f"macOS peer PID: unverified ({error.strerror})")
                return
            if child.wait(timeout=5) or peer_pid != child.pid:
                raise RuntimeError("Peer PID did not match the registered test child")
            print("macOS peer PID: matched the registered direct child")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", type=Path, metavar="NEW_DIR",
                        help="create clean markers for an operator-run session, then exit")
    args = parser.parse_args()
    if args.prepare:
        try:
            args.prepare.mkdir(mode=0o700, exist_ok=False)
        except FileExistsError:
            parser.error(f"fixture directory must be new: {args.prepare}")
        make_fixtures(args.prepare)
        print(f"Prepared {args.prepare.resolve()}")
        return
    system = f"{platform.system()} {platform.release()}"
    if sys.platform == "darwin":
        product_version = platform.mac_ver()[0] or "unknown"
        system = f"macOS {product_version} (kernel {system})"
    print(f"{system}, {platform.machine()}, UID {os.geteuid()}")
    with tempfile.TemporaryDirectory(prefix="w02-") as directory:
        root = Path(directory)
        make_fixtures(root)
        owner_controls(root)
        pipe_controls(root)
        integrity_controls()
        peer_control(root)
    print("Local controls complete. Real Claude Code and AT-27 require separate evidence.")


if __name__ == "__main__":
    main()
