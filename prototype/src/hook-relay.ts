// Claude Code hook command: forwards the hook payload to the Banyan server over the node's Unix
// socket. It must never block or influence Claude Code: it prints nothing and always exits 0.
import { connect } from "node:net";

const socketPath = process.env.BANYAN_HOOK_SOCK;
const done = () => process.exit(0);
setTimeout(done, 1500).unref();

const chunks: Buffer[] = [];
let size = 0;
process.stdin.on("data", (c: Buffer) => {
  size += c.length;
  if (size <= 1_000_000) chunks.push(c);
});
process.stdin.on("end", () => {
  if (!socketPath) return done();
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return done();
  }
  const line = JSON.stringify({ node: process.env.BANYAN_NODE_ID, run: process.env.BANYAN_RUN_ID, payload }) + "\n";
  const sock = connect(socketPath, () => sock.end(line));
  sock.on("close", done);
  sock.on("error", done);
});
