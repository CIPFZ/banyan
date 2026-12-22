import test from "node:test";
import assert from "node:assert/strict";
import { describeUncommitted, describeUncommittedAll, unquotePath } from "../web/src/lib/uncommitted.js";

test("uncommitted lines become readable Chinese with the path kept", () => {
  assert.equal(describeUncommitted("?? dirty.txt"), "新文件 dirty.txt");
  assert.equal(describeUncommitted(" M src/a.ts"), "已修改 src/a.ts");
  assert.equal(describeUncommitted(" A new.txt"), "新文件 new.txt");
  assert.equal(describeUncommitted("M  src/a.ts"), "已修改（已暂存） src/a.ts");
  assert.equal(describeUncommitted("MM src/a.ts"), "已修改（已暂存，另有未暂存的修改） src/a.ts");
  assert.equal(describeUncommitted("AM new.txt"), "新文件（已暂存，工作区已修改） new.txt");
  assert.equal(describeUncommitted("A  new.txt"), "新文件（已暂存） new.txt");
  assert.equal(describeUncommitted(" D gone.txt"), "已删除 gone.txt");
  assert.equal(describeUncommitted("D  gone.txt"), "已删除（已暂存） gone.txt");
  assert.equal(describeUncommitted("MD gone.txt"), "已修改（已暂存，工作区已删除） gone.txt");
  assert.equal(describeUncommitted("AD gone.txt"), "新文件（已暂存，工作区已删除） gone.txt");
  assert.equal(describeUncommitted("R  old.txt -> new.txt"), "已重命名（已暂存） old.txt -> new.txt");
  assert.equal(describeUncommitted("RM old.txt -> new.txt"), "已重命名（已暂存，工作区已修改） old.txt -> new.txt");
  assert.equal(describeUncommitted("RD old.txt -> new.txt"), "已重命名（已暂存，工作区已删除） old.txt -> new.txt");
  assert.equal(describeUncommitted("C  src.ts -> copy.ts"), "已复制（已暂存） src.ts -> copy.ts");
  assert.equal(describeUncommitted(" T link.ts"), "类型变更 link.ts");
  assert.equal(describeUncommitted("DU both.ts"), "冲突（未合并） both.ts");
  assert.equal(describeUncommitted("UD both.ts"), "冲突（未合并） both.ts");
  assert.equal(describeUncommitted("UU both.ts"), "冲突（未合并） both.ts");
  assert.equal(describeUncommitted("AA both.ts"), "冲突（未合并） both.ts");
  assert.equal(describeUncommitted("!! ignored.log"), "已忽略 ignored.log");
  assert.equal(describeUncommitted("XY weird.txt"), "XY weird.txt");
  assert.equal(describeUncommitted("MZ odd.txt"), "已修改（已暂存，工作区状态码 Z） odd.txt");
  assert.equal(describeUncommitted("?? "), "??");
  assert.equal(describeUncommitted(""), "");
});

test("quoted paths are unquoted, keeping Chinese and spaces", () => {
  assert.equal(describeUncommitted('?? "空 格.txt"'), "新文件 空 格.txt");
  assert.equal(describeUncommitted('?? "q\\"t.txt"'), "新文件 q\"t.txt");
  assert.equal(describeUncommitted('R  "b c.txt" -> "d e.txt"'), "已重命名（已暂存） b c.txt -> d e.txt");
  assert.equal(describeUncommitted('R  "\\344\\270\\255\\346\\226\\207.txt" -> "\\346\\226\\260.txt"'), "已重命名（已暂存） 中文.txt -> 新.txt");
  assert.equal(unquotePath('"a\\tb.txt"'), "a\tb.txt");
  assert.equal(unquotePath("plain name.txt"), "plain name.txt");
  assert.equal(describeUncommittedAll(["?? a.txt", " M b.txt"]), "新文件 a.txt\n已修改 b.txt");
});
