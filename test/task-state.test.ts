import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SerialOutputQueue, TaskActivityGate, TaskStateMachine } from "../src/task-state.ts";

test("task state machine tracks running, stopping, failed and completed", () => {
  const states = new TaskStateMachine();
  assert.equal(states.start("s1", 100).phase, "running");
  assert.equal(states.update("s1", "stopping", 200).phase, "stopping");
  assert.equal(states.update("s1", "stopped", 300).startedAt, 100);
  assert.equal(states.start("s1", 400).phase, "running");
  assert.equal(states.update("s1", "failed", 500).phase, "failed");
  assert.equal(states.update("s1", "completed", 600).phase, "completed");
  states.clear("s1");
  assert.equal(states.get("s1"), undefined);
});

test("task state persists and interrupts active work after restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-qq-tasks-"));
  const file = join(dir, "tasks.json");
  try {
    const first = new TaskStateMachine(file);
    first.start("s1", 100);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).tasks.s1.phase, "running");
    const restarted = new TaskStateMachine(file);
    assert.equal(restarted.get("s1")?.phase, "failed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("cancelled progress output is skipped after the final reply barrier", async () => {
  const queue = new SerialOutputQueue();
  const gate = new TaskActivityGate(() => true);
  const events: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const first = queue.run("s1", async () => { await blocked; events.push("earlier-output"); });
  const pendingProgress = queue.run("s1", async () => { if (gate.canSend) events.push("progress"); });
  gate.cancel();
  release();
  await Promise.all([first, pendingProgress]);
  await queue.run("s1", async () => { events.push("final"); });
  assert.deepEqual(events, ["earlier-output", "final"]);
});

test("serial output queue preserves per-session order and isolates failures", async () => {
  const queue = new SerialOutputQueue();
  const events: string[] = [];
  const first = queue.run("s1", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    events.push("first");
  });
  const second = queue.run("s1", async () => { events.push("second"); });
  const independent = queue.run("s2", async () => { events.push("independent"); });
  await Promise.all([first, second, independent]);
  assert.deepEqual(events, ["independent", "first", "second"]);

  await queue.run("s1", async () => { throw new Error("boom"); }).catch(() => {});
  await queue.run("s1", async () => { events.push("after-failure"); });
  assert.equal(events.at(-1), "after-failure");
});
