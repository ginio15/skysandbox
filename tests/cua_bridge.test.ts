import assert from "node:assert/strict";
import test from "node:test";
import { SkySandboxOrchestrator } from "../src/checkpoint_orchestrator.ts";
import { executeOpenAIComputerCall } from "../src/cua_bridge.ts";
import { InMemorySandboxFactory } from "../src/mock_sandbox.ts";
import { GateDisposition } from "../src/types.ts";
import type { AgentDesktopSnapshotEnvelope } from "../src/types.ts";

const SNAP: AgentDesktopSnapshotEnvelope = {
  version: "2.7",
  ok: true,
  command: "snapshot",
  data: {
    app: "Chrome",
    snapshot_id: "snap42",
    origin: "https://console.example.com",
    tree: {
      role: "window",
      name: "Console",
      ref_id: "@snap42:e1",
      bounds: { x: 0, y: 0, width: 1280, height: 800 },
      children: [
        {
          role: "textbox",
          name: "Search",
          ref_id: "@snap42:e2",
          focused: true,
          available_actions: ["Type"],
          bounds: { x: 50, y: 50, width: 300, height: 34 },
        },
        {
          role: "button",
          name: "Build Project",
          ref_id: "@snap42:e3",
          available_actions: ["Click"],
          bounds: { x: 100, y: 200, width: 160, height: 40 },
        },
        {
          role: "button",
          name: "Delete Cluster",
          ref_id: "@snap42:e4",
          available_actions: ["Click"],
          bounds: { x: 320, y: 200, width: 180, height: 40 },
        },
      ],
    },
  },
};

test("executeOpenAIComputerCall fuses pixel clicks to scoped @refs and checkpoints risky hits", async () => {
  const factory = new InMemorySandboxFactory();
  const orch = new SkySandboxOrchestrator(factory);
  await orch.boot();
  orch.ingestSnapshot(SNAP, 1000);

  // Pixel click inside Build Project promotes to @snap42:e3
  const r1 = await executeOpenAIComputerCall(
    orch,
    { call_id: "call_1", bound_snapshot_id: "snap42", action: { type: "click", x: 150, y: 215 } },
    1050,
  );
  assert.equal(r1.ok, true);
  assert.equal(r1.disposition, GateDisposition.EXECUTED);
  assert.ok(r1.commandSummary.includes("@snap42:e3"));

  // Pixel click inside Delete Cluster auto-checkpoints the microVM before clicking
  const r2 = await executeOpenAIComputerCall(
    orch,
    { call_id: "call_2", bound_snapshot_id: "snap42", action: { type: "click", x: 380, y: 215 } },
    1080,
  );
  assert.equal(r2.disposition, GateDisposition.EXECUTED_WITH_CHECKPOINT);
  assert.ok(r2.checkpointId);

  // Stale bound_snapshot_id rejected deterministically
  const stale = await executeOpenAIComputerCall(
    orch,
    { call_id: "call_3", bound_snapshot_id: "snap99", action: { type: "click", x: 150, y: 215 } },
    1090,
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.disposition, GateDisposition.BLOCKED_STALE_SNAPSHOT);

  // Type binds to focused node with secret redaction
  const typed = await executeOpenAIComputerCall(
    orch,
    { call_id: "call_4", bound_snapshot_id: "snap42", action: { type: "type", text: "top-secret", secret: true } },
    1100,
  );
  assert.equal(typed.ok, true);
  assert.ok(!typed.commandSummary.includes("top-secret"));
});
