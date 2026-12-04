// Builds the environment of node processes from an allowlist.
//
// The server may itself run inside a Claude Code session (as in W-02), whose variables include that
// session's own tokens and gateway settings. Nodes must not inherit them: only the names below, plus
// names the operator passes explicitly with --pass-env, are copied. Values are never logged.
const BASE_NAMES = ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "TZ", "TMPDIR"];

export interface NodeEnv {
  env: Record<string, string>;
  /** Variable names only, for evidence. */
  names: string[];
}

export function buildBaseEnv(passEnv: string[], source: NodeJS.ProcessEnv = process.env): NodeEnv {
  const env: Record<string, string> = {};
  for (const name of [...BASE_NAMES, ...passEnv]) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  const lang = source.LANG && /utf-?8/i.test(source.LANG) ? source.LANG : "C.UTF-8";
  env.LANG = lang;
  env.LC_CTYPE = lang;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return { env, names: Object.keys(env).sort() };
}

export function withNodeVars(base: NodeEnv, vars: Record<string, string>): NodeEnv {
  const env = { ...base.env, ...vars };
  return { env, names: Object.keys(env).sort() };
}
