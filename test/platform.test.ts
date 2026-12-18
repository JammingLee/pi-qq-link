import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeProcessEnv } from "../src/process-env.ts";
import { renderSystemdUnit, renderWindowsStartup, serviceBackend, servicePlatform } from "../src/service.ts";

test("bridge child environments remove the Feishu singleton marker", () => {
  const previous = process.env.PI_FEISHU_DAEMON;
  process.env.PI_FEISHU_DAEMON = "1";
  try {
    const env = bridgeProcessEnv({ PI_QQ_DAEMON: "1" });
    assert.equal(env.PI_FEISHU_DAEMON, undefined);
    assert.equal(env.PI_QQ_DAEMON, "1");
    assert.equal(process.env.PI_FEISHU_DAEMON, "1", "sanitizing must not mutate the parent environment");
  } finally {
    if (previous === undefined) delete process.env.PI_FEISHU_DAEMON;
    else process.env.PI_FEISHU_DAEMON = previous;
  }
});

test("service backends are selected for macOS, Linux and Windows", () => {
  assert.equal(serviceBackend("darwin"), "launchagent");
  assert.equal(serviceBackend("linux"), "systemd");
  assert.equal(serviceBackend("win32"), "windows-startup");
  assert.equal(servicePlatform("linux"), "linux");
  assert.throws(() => servicePlatform("freebsd"), /Unsupported platform/);
});

test("systemd unit supervises the bridge and restarts after crashes", () => {
  const unit = renderSystemdUnit({
    node: "/usr/bin/node",
    supervisor: "/home/demo/.pi/agent/packages/pi-qq-link/daemon/supervisor.mjs",
    home: "/home/demo",
    path: "/home/demo/.pi/agent/qq/venv/bin:/usr/bin",
    logDir: "/home/demo/.pi/agent/qq/logs",
  });
  assert.match(unit, /ExecStart="\/usr\/bin\/node" "\/home\/demo\/\.pi\/agent\/packages\/pi-qq-link\/daemon\/supervisor\.mjs"/);
  assert.match(unit, /Restart=always/);
  assert.match(unit, /WantedBy=default\.target/);
  assert.match(unit, /PI_QQ_SUPERVISOR=1/);
  assert.doesNotMatch(unit, /PI_FEISHU_DAEMON/);
});

test("supervisor strips the Feishu marker before launching Pi RPC", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-qq-supervisor-"));
  const output = join(dir, "env.txt");
  const fakePi = join(dir, "fake-pi");
  writeFileSync(fakePi, `#!/bin/sh\nif [ -z "$PI_FEISHU_DAEMON" ]; then echo clean > "$PI_TEST_ENV_OUT"; else echo leaked > "$PI_TEST_ENV_OUT"; fi\nsleep 30\n`);
  chmodSync(fakePi, 0o755);
  const supervisor = fileURLToPath(new URL("../daemon/supervisor.mjs", import.meta.url));
  const child = spawn(process.execPath, [supervisor], {
    env: { ...process.env, PI_BIN: fakePi, PI_QQ_CONFIG_DIR: join(dir, "config"), PI_TEST_ENV_OUT: output, PI_FEISHU_DAEMON: "1" },
    stdio: "ignore",
  });
  try {
    const deadline = Date.now() + 5_000;
    while (!existsSync(output) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(existsSync(output), true, "fake Pi process was not started");
    assert.equal(readFileSync(output, "utf8").trim(), "clean");
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    spawnSync("pkill", ["-f", fakePi], { stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows login startup invokes the installed qqctl entry", () => {
  const script = renderWindowsStartup({
    node: "C:\\Program Files\\nodejs\\node.exe",
    qqctl: "C:\\Users\\Demo User\\.pi\\agent\\packages\\pi-qq-link\\bin\\qqctl.mjs",
  });
  assert.match(script, /^@echo off\r\n/);
  assert.match(script, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\Users\\Demo User\\\.pi\\agent\\packages\\pi-qq-link\\bin\\qqctl\.mjs" start/);
});
