import test from "node:test";
import assert from "node:assert/strict";
import { chooseLayout, renderLayout } from "../src/layout.ts";

test("auto layout keeps short plain prose readable", () => {
  const result = chooseLayout("今天天气不错，适合出门散步。");
  assert.equal(result.markdown, false);
  assert.equal(result.reason, "short-plain-text");
});

test("auto layout preserves structured markdown", () => {
  const result = chooseLayout("## 计划\n\n- 第一步\n- 第二步\n\n**重点**：先测试。");
  assert.equal(result.markdown, true);
  assert.equal(result.reason, "structured-markdown");
});

test("auto layout converts tables and avoids code blocks in markdown", () => {
  assert.equal(chooseLayout("| 项目 | 值 |\n| --- | --- |\n| A | 1 |").markdown, true);
  assert.equal(chooseLayout("```js\nconst a = 1;\n```").markdown, false);
});

test("mobile and desktop profiles preserve friendly markdown", () => {
  assert.equal(chooseLayout("## 标题\n\n- 内容", "mobile").markdown, true);
  assert.equal(chooseLayout("普通段落", "desktop").markdown, true);
  assert.equal(chooseLayout("**重点**", "text").markdown, false);
  assert.equal(chooseLayout("普通段落", "markdown").markdown, true);
});

test("render layout returns chunks and formatting decision", () => {
  const result = renderLayout("## 标题\n\n" + "内容".repeat(1000), "desktop");
  assert.equal(result.markdown, true);
  assert.ok(result.chunks.length >= 1);
  assert.equal(result.decision.mode, "desktop");
});
