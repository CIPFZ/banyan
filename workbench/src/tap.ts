// Writes what a session's terminal received from its program and what the person typed into it:
// the real stream, with its timing, for the measurements in experiments/perf. Off unless the
// workbench is started with `--tap <dir>`. The files hold the sessions' screens, so they belong to
// a test instance with test data, never to one a person works in.
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { join } from "node:path";

export class Tap {
  private out: WriteStream;
  private started = Date.now();

  constructor(dir: string, nodeId: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.out = createWriteStream(join(dir, `${nodeId}.jsonl`), { flags: "a", mode: 0o600 });
  }

  /** One line per record, each with the milliseconds since the run began. */
  private line(record: Record<string, unknown>): void {
    // Written through one stream, so the records keep their order without blocking the workbench.
    this.out.write(`${JSON.stringify({ t: Date.now() - this.started, ...record })}\n`);
  }

  run(runId: string): void {
    this.started = Date.now();
    this.line({ run: runId });
  }

  /** What the program wrote. */
  program(data: string): void {
    this.line({ out: data });
  }

  /** What the person typed (or the page sent). */
  person(data: string): void {
    this.line({ in: data });
  }

  size(cols: number, rows: number): void {
    this.line({ size: [cols, rows] });
  }

  ended(): void {
    this.line({ exit: true });
  }
}
