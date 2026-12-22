// Turns `git status --porcelain` lines into what a person reads in the inspector's work section.
// The server keeps sending the raw lines; only the page turns them into words.

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function changeName(code: string): string | null {
  switch (code) {
    case "M":
      return "已修改";
    case "A":
      return "新文件";
    case "D":
      return "已删除";
    case "R":
      return "已重命名";
    case "C":
      return "已复制";
    case "T":
      return "类型变更";
    case "?":
      return "新文件";
    case "!":
      return "已忽略";
    default:
      return null;
  }
}

/** One porcelain line as Chinese text, keeping the path (and `old -> new`) as git wrote it. */
export function describeUncommitted(line: string): string {
  if (line.length < 4) return line.trim();
  const x = line[0];
  const y = line[1];
  const path = line.slice(3);
  const pair = x + y;
  if (UNMERGED.has(pair) || x === "U" || y === "U") return `冲突（未合并） ${path}`;
  // An untracked file shows `??`; any other code is the change itself, in the index (X) or the worktree (Y).
  const code = x === "?" || x === "!" ? y : y !== " " ? y : x;
  const name = changeName(code);
  if (!name) return `${pair.trim()} ${path}`;
  const staged = x !== " " && x !== "?" && x !== "!";
  return `${name}${staged ? "（已暂存）" : ""} ${path}`;
}

export function describeUncommittedAll(lines: string[]): string {
  return lines.map(describeUncommitted).join("\n");
}
