import assert from "node:assert/strict";
import test from "node:test";
import { SkySandboxOrchestrator } from "../src/checkpoint_orchestrator.ts";
import { InMemorySandboxFactory } from "../src/mock_sandbox.ts";
import { GateDisposition } from "../src/types.ts";
import type { AgentDesktopSnapshotEnvelope } from "../src/types.ts";

function makeSnap(id: string = "s1", origin: string = "https://vercel.com"): AgentDesktopSnapshotEnvelope {
  return {
    version: "2.7",
    ok: true,
    command: "snapshot",
    data: {
      app: "Arc",
      snapshot_id: id,
      origin,
      tree: {
        role: "window",
        name: "Console",
        ref_id: `@${id}:e1`,
        available_actions: ["Focus"],
        children: [
          {
            role: "textbox",
            name: "Secret Key",
            ref_id: `@${id}:e2`,
            focused: true,
            available_actions: ["Type"],
            bounds: { x: 40, y: 80, width: 280, height: 32 },
          },
          {
            role: "button",
            name: "Deploy Preview",
            ref_id: `@${id}:e3`,
            available_actions: ["Click"],
            bounds: { x: 40, y: 150, width: 160, height: 36 },
          },
          {
            role: "button",
            name: "Delete Production",
            ref_id: `@${id}:e4`,
            available_actions: ["Click"],
            bounds: { x: 240, y: 150, width: 180, height: 36 },
          },
        ],
      },
    },
  };
}

test("transactional microVM checkpoint-resume-rollback restores deleted files", async () => {
  const factory = new InMemorySandboxFactory();
  const orch = new SkySandboxOrchestrator(factory);
  const vm = await orch.boot("vm-primary");
  await vm.writeFiles([{ path: "state.json", content: '{"safe":true}' }]);

  const receipt = await orch.runGuardedShell("rm", ["state.json"]);
  assert.equal(receipt.disposition, GateDisposition.EXECUTED_WITH_CHECKPOINT);
  assert.ok(receipt.checkpointId);
  // Original microVM stopped by @vercel/sandbox snapshot(), new resumed VM is active
  assert.equal(vm.active, false);
  assert.equal(orch.currentSandbox?.active, true);

  const missing = await orch.currentSandbox!.runCommand("cat", ["state.json"]);
  assert.equal(missing.exitCode, 1);

  await orch.rollback(receipt.checkpointId!);
  const restored = await orch.currentSandbox!.runCommand("cat", ["state.json"]);
  assert.equal(restored.exitCode, 0);
  assert.equal(await restored.stdout(), '{"safe":true}');
  assert.equal(orch.verifyCheckpointLedger(), true);
});

test("enforces origin allowlist, snapshot age, secret redaction, and shell firewall", async () => {
  const factory = new InMemorySandboxFactory();
  const orch = new SkySandboxOrchestrator(factory, {
    allowedOrigins: ["https://vercel.com"],
    maxObservationAgeMs: 500,
  });
  await orch.boot();

  // Secret input redacted in summary & passed via --stdin
  orch.ingestSnapshot(makeSnap("s1"), 1000);
  const sec = await orch.executeRefAction({
    actionId: "sec-1",
    command: "type",
    ref: "@s1:e2",
    text: "my-secret-value",
    secret: true,
    nowMs: 1100,
  });
  assert.equal(sec.ok, true);
  assert.ok(!sec.commandSummary.includes("my-secret-value"));
  assert.ok(sec.commandSummary.includes("--stdin"));

  // Destructive button triggers auto-checkpoint
  const dest = await orch.executeRefAction({
    actionId: "dest-1",
    command: "click",
    ref: "@s1:e4",
    nowMs: 1200,
  });
  assert.equal(dest.disposition, GateDisposition.EXECUTED_WITH_CHECKPOINT);
  assert.ok(dest.checkpointId);

  // Expired snapshot rejected
  const stale = await orch.executeRefAction({
    actionId: "stale-1",
    command: "click",
    ref: "@s1:e3",
    nowMs: 2500,
  });
  assert.equal(stale.disposition, GateDisposition.BLOCKED_STALE_SNAPSHOT);

  // Untrusted origin rejected
  orch.ingestSnapshot(makeSnap("s2", "https://evil.example"), 3000);
  const badOrigin = await orch.executeRefAction({
    actionId: "org-1",
    command: "click",
    ref: "@s2:e3",
    nowMs: 3050,
  });
  assert.equal(badOrigin.disposition, GateDisposition.BLOCKED_ORIGIN_POLICY);

  // Blocked destructive shell pattern rejected
  const badShell = await orch.runGuardedShell("rm", ["-rf", "/"]);
  assert.equal(badShell.disposition, GateDisposition.BLOCKED_COMMAND_POLICY);
});
