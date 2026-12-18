import test from "node:test";
import assert from "node:assert/strict";
import { classifyDoctorHealth } from "../src/doctor.ts";

const healthy = {
  config: true,
  gatewayFresh: true,
  qqReady: true,
  persistence: true,
  disk: true,
  recentErrors: 0,
  secretAgeDays: 1,
};

test("doctor does not require systemd when the gateway is healthy", () => {
  assert.equal(classifyDoctorHealth(healthy), "ok");
});

test("doctor reports runtime failures independently of autostart", () => {
  assert.equal(classifyDoctorHealth({ ...healthy, gatewayFresh: false }), "error");
  assert.equal(classifyDoctorHealth({ ...healthy, qqReady: false }), "warning");
  assert.equal(classifyDoctorHealth({ ...healthy, persistence: false }), "error");
});
