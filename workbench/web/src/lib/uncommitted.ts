// Turns `git status --porcelain` lines into what a person reads in the inspector's work section.
// The server keeps sending the raw lines; only the page turns them into words.
// Keep this file free of imports so the node tests under workbench/test can pull it in directly.

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

const CHANGE: Record<string, string> = {
  M: "已修改",
  A: "新文件",
  D: "已删除",
  R: "已重命名",
  C: "已复制",
  T: "类型变更",
  "?": "新文件",
  "!": "已忽略",
};

/** Removes git's C-style quoting and octal escapes, so non-ASCII paths read as written. */
export function unquotePath(raw: string): string {
  if (raw.length < 2 || raw[0] !== '"' || raw[raw.length - 1] !== '"') return raw;
  const s = raw.slice(1, -1);
  const bytes: number[] = [];
  const enc = new TextEncoder();
  const push = (text: string) => bytes.push(...enc.encode(text));
  const simple: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", '"': '"' };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== "\\" || i + 1 >= s.length) {
      push(ch);
      continue;
    }
    const next = s[i + 1];
    if (/[0-7]/.test(next)) {
      let oct = next;
      let j = i + 2;
      while (j < s.length && oct.length < 3 && /[0-7]/.test(s[j])) oct += s[j++];
      bytes.push(parseInt(oct, 8));
      i = j - 1;
    } else if (next in simple) {
      push(simple[next]);
      i++;
    } else {
      push(next);
      i++;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Splits `old -> new` (each side possibly quoted), leaving a plain path alone. */
function splitRename(path: string): string {
  if (!path.startsWith('"')) return path;
  // Walk the first quoted path, then look for ` -> ` followed by another quoted path.
  let i = 1;
  while (i < path.length) {
    if (path[i] === "\\") i += 2;
    else if (path[i] === '"') break;
    else i++;
  }
  if (path.slice(i + 1, i + 5) !== " -> " || path[i + 5] !== '"') return unquotePath(path);
  return `${unquotePath(path.slice(0, i + 1))} -> ${unquotePath(path.slice(i + 5))}`;
}

function name(code: string): string | null {
  return CHANGE[code] ?? null;
}

/** One porcelain line as Chinese text, keeping the path (and `old -> new`) as git wrote it. */
export function describeUncommitted(line: string): string {
  if (line.length < 4) return line.trim();
  const x = line[0];
  const y = line[1];
  const path = splitRename(line.slice(3));
  const pair = x + y;
  if (UNMERGED.has(pair) || x === "U" || y === "U") return `冲突（未合并） ${path}`;
  if (x === "?" || x === "!") return `${name(x)} ${path}`;
  // X is the index (staged), Y the worktree. With both set, name the staged change and say what the worktree adds.
  const staged = x !== " " ? name(x) : null;
  const unstaged = y !== " " ? name(y) : null;
  if (staged) {
    const rest = y === " " ? null : unstaged ? (x === y ? "另有未暂存的修改" : `工作区${unstaged}`) : `工作区状态码 ${y}`;
    return `${staged}（已暂存${rest ? `，${rest}` : ""}） ${path}`;
  }
  if (unstaged) return `${unstaged} ${path}`;
  if (x === " ") return `${y} ${path}`;
  return `${pair.trim()} ${path}`;
}

export function describeUncommittedAll(lines: string[]): string {
  return lines.map(describeUncommitted).join("\n");
}
