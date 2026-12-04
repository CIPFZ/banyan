// The entry passphrase of the workbench: what is stored of it, how it is checked, and the command
// that sets it. The passphrase itself is never written anywhere; the data directory keeps only a
// scrypt hash of it.
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const scryptAsync = (secret: string, salt: Buffer, keylen: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scrypt(secret, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key))));

/** The shortest passphrase accepted when it is set. Six characters (for example six digits) is the
 *  owner's choice; guessing is held off by making an address wait after repeated failures, not by
 *  the length alone. */
export const PASSPHRASE_MIN = 6;
const COST = { N: 16384, r: 8, p: 1, keylen: 64 };
/** Above this, parameters from a tampered file could make one attempt cost seconds. */
const MAX_WORK = 1 << 24;

/** `scrypt$N$r$p$salt$key`, all numbers and buffers in hexadecimal. */
export async function hashPassphrase(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(secret, salt, COST.keylen, { N: COST.N, r: COST.r, p: COST.p });
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("hex"), key.toString("hex")].join("$");
}

export function checkPassphrase(stored: string, secret: string): Promise<boolean> {
  const parts = stored.trim().split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return Promise.resolve(false);
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (![N, r, p].every((n) => Number.isInteger(n) && n >= 1) || N * r * p > MAX_WORK) return Promise.resolve(false);
  const expected = Buffer.from(parts[5]!, "hex");
  const salt = Buffer.from(parts[4]!, "hex");
  if (!expected.length || expected.length > 256 || salt.length > 256) return Promise.resolve(false);
  return scryptAsync(secret, salt, expected.length, { N, r, p }).then((key) => timingSafeEqual(expected, key));
}

/** Whether a stored hash has the form this version can check. */
export function isPassphraseHash(stored: string): boolean {
  return /^scrypt\$\d+\$\d+\$\d+\$[0-9a-f]*\$[0-9a-f]+$/.test(stored.trim());
}

/** Stores the hash of a new passphrase. Callers end existing sessions when they use it. */
export async function setPassphrase(file: string, secret: string): Promise<void> {
  if ([...secret].length < PASSPHRASE_MIN) throw new Error(`进入口令至少 ${PASSPHRASE_MIN} 个字符`);
  const encoded = await hashPassphrase(secret);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, `${encoded}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  //   node dist/src/passphrase.js set <文件>      the passphrase is read from standard input
  const [verb, file] = process.argv.slice(2);
  if (verb !== "set" || !file) {
    console.error("用法：node dist/src/passphrase.js set <文件>（口令从标准输入读一行，不出现在参数里）");
    process.exit(2);
  }
  try {
    await setPassphrase(file, readFileSync(0, "utf8").split("\n")[0] ?? "");
    console.log("进入口令已设置。已进入的浏览器会话全部结束，需要重新输入口令。");
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
