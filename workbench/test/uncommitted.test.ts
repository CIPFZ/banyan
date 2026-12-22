import test from "node:test";
import assert from "node:assert/strict";
import { describeUncommitted } from "../web/src/lib/uncommitted.js";

test("uncommitted lines become readable Chinese with the path kept", () => {
  assert.equal(describeUncommitted("?? dirty.txt"), "新文件 dirty.txt");
  assert.equal(describeUncommitted(" M src/a.ts"), "已修改 src/a.ts");
  assert.equal(describeUncommitted("M  src/a.ts"), "已修改（已暂存） src/a.ts");
  assert.equal(describeUncommitted("MM src/a.ts"), "已修改（已暂存） src/a.ts");
  assert.equal(describeUncommitted("A  new.txt"), "新文件（已暂存） new.txt");
  assert.equal(describeUncommitted(" D gone.txt"), "已删除 gone.txt");
  assert.equal(describeUncommitted("D  gone.txt"), "已删除（已暂存） gone.txt");
  assert.equal(describeUncommitted("R  old.txt -> new.txt"), "已重命名（已暂存） old.txt -> new.txt");
  assert.equal(describeUncommitted("C  src.ts -> copy.ts"), "已复制（已暂存） src.ts -> copy.ts");
  assert.equal(describeUncommitted(" T link.ts"), "类型变更 link.ts");
  assert.equal(describeUncommitted("UU both.ts"), "冲突（未合并） both.ts");
  assert.equal(describeUncommitted("AA both.ts"), "冲突（未合并） both.ts");
  assert.equal(describeUncommitted("!! ignored.log"), "已忽略 ignored.log");
  assert.equal(describeUncommitted("XY weird.txt"), "XY weird.txt");
  assert.equal(describeUncommitted(""), "");
});
