import test from "node:test";
import assert from "node:assert/strict";
import { ApiCircuitBreaker } from "../src/api-circuit.ts";

test("API circuit opens after repeated failures and rejects calls", async () => {
  const circuit = new ApiCircuitBreaker(2, 1_000);
  circuit.failure("message", 0);
  circuit.failure("message", 10);
  await assert.rejects(() => circuit.wait("message", 20), /circuit open/);
  circuit.success("message");
  await circuit.wait("message", 20);
});
