// Run records persisted across server restarts. Records describe runs; they never contain terminal
// output, credentials or environment values.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface RunRecord {
  runId: string;
  /** Claude Code session id passed with --session-id (or the id resumed with --resume). */
  sessionId: string;
  holder: "direct" | "tmux";
  pid: number;
  startedAt: string;
  resumedFrom?: string;
  endedAt?: string;
  exitCode?: number | null;
  signal?: number | null;
  /** How the end was established: observed by this server, or inferred after a restart. */
  endReason?: string;
}

export interface StateFile {
  format: "banyan-proto-state/1";
  nodes: Record<string, { runs: RunRecord[] }>;
}

export class StateStore {
  private file: string;
  data: StateFile;
  constructor(runtimeDir: string) {
    this.file = join(runtimeDir, "state.json");
    this.data = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as StateFile)
      : { format: "banyan-proto-state/1", nodes: {} };
  }
  runs(nodeId: string): RunRecord[] {
    return (this.data.nodes[nodeId] ??= { runs: [] }).runs;
  }
  last(nodeId: string): RunRecord | undefined {
    const runs = this.runs(nodeId);
    return runs[runs.length - 1];
  }
  save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
