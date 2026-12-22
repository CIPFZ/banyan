// Unit tests of the two pure helpers in src/git.ts: the slug a session title gives to a branch and
// the name a Git address gives to a repository. They need no repository, server or terminal;
// server.test.ts covers how the server uses both.
//
// First written by a Claude Code session that worked in a worktree of this repository during the
// phase-1 self-use check (commit 0b5c05b in the candidate clone, see experiments/phase1). Its
// review pointed out the behaviours that are now fixed below: accents inside a word, ß, and "?"
// or "#" in a local path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { branchSlug, repoBasename, repoKey } from "../src/git.js";

type Row = readonly [string, string];

/** Checks each `[input, expected]` row; a failure names the input that went wrong. */
function expectEach(fn: (input: string) => string, rows: readonly Row[]): void {
  for (const [input, expected] of rows) assert.equal(fn(input), expected, JSON.stringify(input));
}

const words: readonly Row[] = [
  ["Add export", "add-export"],
  ["  Add   export  ", "add-export"],
  ["ADD EXPORT", "add-export"],
  ["Add-Export", "add-export"],
  ["add_export", "add-export"],
  ["Add\texport", "add-export"],
  ["v2 export", "v2-export"],
  ["fix/auth: export?", "fix-auth-export"],
  ["@scope/pkg", "scope-pkg"],
  ["C++", "c"],
];

/** Forms that NFKD takes apart into plain letters and digits. */
const folded: readonly Row[] = [
  ["Ｅｘｐｏｒｔ", "export"],
  ["１２３", "123"],
  ["ﬁx", "fix"],
  ["x²", "x2"],
  ["Ⅱ", "ii"],
  ["café", "cafe"],
];

/** Titles at and beyond the limit of 32 characters. */
const limit: readonly Row[] = [
  ["a".repeat(31), "a".repeat(31)],
  ["a".repeat(32), "a".repeat(32)],
  ["a".repeat(100), "a".repeat(32)],
  [`${"x".repeat(31)} y`, "x".repeat(31)],
  [`${"x".repeat(32)} y`, "x".repeat(32)],
  ["a b c d e f g h i j k l m n o p q", "a-b-c-d-e-f-g-h-i-j-k-l-m-n-o-p"],
  ["order cancel and order export again and again", "order-cancel-and-order-export-ag"],
];

/** Nothing a branch can use is left; the server then names the branch after the session id alone. */
const unusable = ["", " ", "-", "---", "_", "…", "—", "— 订单导出 —", "接口约定", "日本語", "Привет", "🙂"];

/** Accented letters keep their base letter; ß becomes ss. */
const accented: readonly Row[] = [
  ["naïve", "naive"],
  ["straße", "strasse"],
  ["Ångström", "angstrom"],
  ["İstanbul", "istanbul"],
];

test("branchSlug: a title gives lower-case words joined by single dashes", () => expectEach(branchSlug, words));

test("branchSlug: full-width letters, ligatures and similar forms are folded to ASCII", () => expectEach(branchSlug, folded));

test("branchSlug: a title without letters or digits gives an empty slug", () => {
  for (const title of unusable) assert.equal(branchSlug(title), "", JSON.stringify(title));
});

test("branchSlug: accented letters give their base letter and ß gives ss", () => expectEach(branchSlug, accented));

test("branchSlug: a slug is cut at 32 characters and a dash at the cut is dropped", () => expectEach(branchSlug, limit));

test("branchSlug: a slug is only lower-case letters, digits and single dashes, in at most 32 characters", () => {
  const titles = [...words, ...folded, ...accented, ...limit].map(([title]) => title).concat(unusable);
  for (const title of titles) {
    const slug = branchSlug(title);
    assert.ok(slug === "" || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug), `${JSON.stringify(title)} gives ${JSON.stringify(slug)}`);
    assert.ok(slug.length <= 32, `${JSON.stringify(title)} gives ${slug.length} characters`);
  }
});

/** The last element of the address, in each of the forms Git accepts. */
const addresses: readonly Row[] = [
  ["https://github.com/owner/repo.git", "repo"],
  ["https://github.com/owner/repo", "repo"],
  ["https://github.com/owner/repo/", "repo"],
  ["https://github.com/owner/repo.git/", "repo"],
  ["https://github.com/owner/repo.GIT/", "repo"],
  ["git@github.com:owner/repo.git", "repo"],
  ["git@github.com:/owner/repo.git", "repo"],
  ["ssh://git@host:29418/owner/repo.git", "repo"],
  ["file:///srv/git/remote.git", "remote"],
  ["/srv/git/remote.git", "remote"],
  ["x.git", "x"],
  ["https://git.example.com/组/库.git", "库"],
  ["C:\\repos\\proj.git", "proj"],
  ["C:/repos/proj.git", "proj"],
];

/** A query or fragment is dropped first, then the trailing slash, then the suffix. */
const decorated: readonly Row[] = [
  ["https://github.com/owner/repo.git#readme", "repo"],
  ["https://github.com/owner/repo.git?tab=readme-ov-file#readme", "repo"],
  ["https://github.com/owner/repo#readme", "repo"],
  ["https://github.com/owner/repo.git/?tab=readme", "repo"],
  ["https://github.com/owner/repo/?ref=main", "repo"],
];

/** Nothing is left to name the repository by: no segment, or one without a letter or digit. */
const nameless = ["", "/", "//", "///", ":", ":::", "?", "#", "?.git", ".git", "/.git"];

/** A local path is not a URL: `#` and `?` in it are ordinary characters. */
const localPaths: readonly Row[] = [
  ["/srv/repos/c#/tool.git", "tool"],
  ["/srv/repos/a?b/repo.git", "repo"],
  ["/srv/repos/project#1", "project#1"],
];

/** What is left of an address with no path, a percent-encoded name, or one without a scheme: the host,
 *  or the name as written. */
const asWritten: readonly Row[] = [
  ["https://github.com", "github.com"],
  ["https://host/owner/my%20repo.git", "my%20repo"],
  ["?x#y", "?x#y"],
];

test("repoBasename: a Git address gives its last element, without the .git suffix", () => expectEach(repoBasename, addresses));

test("repoBasename: a query or fragment is not part of the name", () => expectEach(repoBasename, decorated));

test("repoBasename: a local path keeps the # and ? in its names", () => expectEach(repoBasename, localPaths));

test("repoBasename: an address with nothing left to use is called repo", () => {
  for (const location of nameless) assert.equal(repoBasename(location), "repo", JSON.stringify(location));
});

test("repoBasename: a name is never empty and holds no path separator", () => {
  const locations = [...addresses, ...decorated, ...localPaths, ...asWritten].map(([location]) => location).concat(nameless);
  for (const location of locations) {
    const name = repoBasename(location);
    assert.ok(name, JSON.stringify(location));
    assert.ok(!/[/:\\]/.test(name), `${JSON.stringify(location)} gives ${JSON.stringify(name)}`);
  }
});

/** The forms Git accepts for one repository, and what tells different repositories apart. */
const keys: readonly Row[] = [
  ["git@github.com:owner/repo.git", "github.com/owner/repo"],
  ["git@github.com:/owner/repo.git", "github.com/owner/repo"],
  ["ssh://git@github.com/owner/repo.git", "github.com/owner/repo"],
  ["ssh://git@github.com:22/owner/repo.git", "github.com/owner/repo"],
  ["https://github.com/owner/repo.git", "github.com/owner/repo"],
  ["https://github.com:443/owner/repo/", "github.com/owner/repo"],
  ["http://github.com/owner/repo", "github.com/owner/repo"],
  ["HTTPS://GIT@GitHub.com/Owner/Repo.GIT", "github.com/Owner/Repo"],
  ["git://github.com/owner/repo.git", "github.com/owner/repo"],
  ["ssh://git@host:29418/owner/repo.git", "host:29418/owner/repo"],
  ["https://git.example.com/组/库.git", "git.example.com/组/库"],
  ["/srv/git/remote.git", "path//srv/git/remote"],
  ["file:///srv/git/remote.git", "path//srv/git/remote"],
  ["C:/repos/proj.git", "path/C:/repos/proj"],
  // Space, a tab or a line break at either end of the address.
  ["  git@github.com:owner/repo.git  ", "github.com/owner/repo"],
  ["\thttps://github.com/owner/repo.git\n", "github.com/owner/repo"],
  ["\n/srv/git/remote.git\r\n", "path//srv/git/remote"],
  ["\tfile:///srv/git/remote.git  ", "path//srv/git/remote"],
  // Several slashes at the end, on their own or after the suffix.
  ["git@github.com:owner/repo//", "github.com/owner/repo"],
  ["https://github.com/owner/repo///", "github.com/owner/repo"],
  ["ssh://git@host:29418/owner/repo.git//", "host:29418/owner/repo"],
  ["/srv/git/remote///", "path//srv/git/remote"],
  // The suffix in upper case or mixed case; the path keeps its own case.
  ["git@github.com:owner/repo.GIT", "github.com/owner/repo"],
  ["https://github.com/Owner/Repo.gIT", "github.com/Owner/Repo"],
  ["ssh://git@host:29418/owner/repo.Git", "host:29418/owner/repo"],
  ["/srv/git/remote.GiT", "path//srv/git/remote"],
  ["file:///srv/git/remote.Git", "path//srv/git/remote"],
  // A file:// address with one or more slashes at the end.
  ["file:///srv/git/remote/", "path//srv/git/remote"],
  ["file:///srv/git/remote.git/", "path//srv/git/remote"],
  ["file:///srv/git/remote///", "path//srv/git/remote"],
  // A port other than the default one, on https and http; and the default port of http, written out.
  ["https://github.com:8443/owner/repo.git", "github.com:8443/owner/repo"],
  ["http://github.com:8080/owner/repo.git", "github.com:8080/owner/repo"],
  ["http://github.com:80/owner/repo.git", "github.com/owner/repo"],
  // The scp-like form without the suffix, or with the suffix followed by slashes; a local path
  // ending in ".git/".
  ["git@github.com:owner/repo", "github.com/owner/repo"],
  ["git@github.com:owner/repo.git/", "github.com/owner/repo"],
  ["git@github.com:owner/repo.GIT//", "github.com/owner/repo"],
  ["/srv/git/remote.git/", "path//srv/git/remote"],
  // The host in upper case or mixed case, in each form that has a host.
  ["git@GitHub.com:owner/repo.git", "github.com/owner/repo"],
  ["ssh://git@GITHUB.COM:22/owner/repo.git", "github.com/owner/repo"],
  ["git://GitHub.com/owner/repo.git", "github.com/owner/repo"],
  // A percent-encoded path and the same path written plainly; a local path is not a URL and keeps
  // its text as written.
  ["https://github.com/owner/my%20repo.git", "github.com/owner/my repo"],
  ["https://github.com/owner/my repo.git", "github.com/owner/my repo"],
  ["ssh://git@host:29418/owner/my%20repo.git", "host:29418/owner/my repo"],
  ["https://git.example.com/%E7%BB%84/%E5%BA%93.git", "git.example.com/组/库"],
  ["/srv/git/my%20repo.git", "path//srv/git/my%20repo"],
  // The scheme in upper case: ssh with its default port, and file.
  ["SSH://git@github.com:22/owner/repo.git", "github.com/owner/repo"],
  ["FILE:///srv/git/remote.git", "path//srv/git/remote"],
  // Another user name, or none; the user is not part of the key.
  ["gitlab-deploy@github.com:owner/repo.git", "github.com/owner/repo"],
  ["ssh://host:29418/owner/repo.git", "host:29418/owner/repo"],
];

test("repoKey: every form of one repository gives one key", () => expectEach(repoKey, keys));

test("repoKey: different repositories give different keys", () => {
  const distinct = [
    "git@github.com:owner/repo.git",
    "git@github.com:other/repo.git",
    "git@github.com:owner/repo2.git",
    "git@gitlab.com:owner/repo.git",
    "ssh://git@host:29418/owner/repo.git",
    "/srv/git/remote.git",
  ];
  const seen = new Set(distinct.map(repoKey));
  assert.equal(seen.size, distinct.length);
  for (const address of distinct) assert.ok(repoKey(address), JSON.stringify(address));
});
