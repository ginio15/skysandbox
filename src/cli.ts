#!/usr/bin/env node
/**
 * SkySandbox CLI — runnable microVM transactional checkpoint/rollback demo,
 * 24-scenario benchmark, and zero-dependency stdio JSON-RPC 2.0 MCP server.
 */

import { SkySandboxOrchestrator } from "./checkpoint_orchestrator.ts";
import { executeOpenAIComputerCall } from "./cua_bridge.ts";
import { runStdioMcpServer } from "./mcp_server.ts";
import { InMemorySandboxFactory } from "./mock_sandbox.ts";
import { GateDisposition } from "./types.ts";
import type { AgentDesktopSnapshotEnvelope, GateDispositionCode } from "./types.ts";

function sampleSnapshot(snapshotId: string = "s8f3k2p9"): AgentDesktopSnapshotEnvelope {
  return {
    version: "2.7",
    ok: true,
    command: "snapshot",
    data: {
      app: "Arc",
      snapshot_id: snapshotId,
      origin: "https://vercel.com",
      tree: {
        role: "window",
        name: "Deployments",
        ref_id: `@${snapshotId}:e1`,
        available_actions: ["Focus"],
        bounds: { x: 0, y: 0, width: 1280, height: 800 },
        children: [
          {
            role: "textbox",
            name: "API Token",
            ref_id: `@${snapshotId}:e2`,
            focused: true,
            available_actions: ["Type", "Focus"],
            bounds: { x: 80, y: 100, width: 320, height: 36 },
          },
          {
            role: "button",
            name: "Promote Staging",
            ref_id: `@${snapshotId}:e3`,
            available_actions: ["Click", "Focus"],
            bounds: { x: 80, y: 180, width: 180, height: 40 },
          },
          {
            role: "button",
            name: "Delete Production Project",
            ref_id: `@${snapshotId}:e4`,
            available_actions: ["Click"],
            bounds: { x: 300, y: 180, width: 220, height: 40 },
          },
        ],
      },
    },
  };
}

async function runDemo(): Promise<void> {
  const factory = new InMemorySandboxFactory();
  const orch = new SkySandboxOrchestrator(factory, {
    allowedOrigins: ["https://vercel.com"],
  });
  const vm = await orch.boot("vercel-cua-demo");
  await vm.writeFiles([{ path: "config.json", content: '{"env":"production","replicas":6}' }]);
  orch.ingestSnapshot(sampleSnapshot("s8f3k2p9"), 1000);

  console.log("SkySandbox Transactional MicroVM CUA Demo\n");

  const r1 = await orch.executeRefAction({
    actionId: "step-1",
    command: "click",
    ref: "@s8f3k2p9:e3",
    nowMs: 1050,
  });
  console.log(`1. Safe @ref click -> ${r1.disposition} (${r1.commandSummary})`);

  const r2 = await orch.executeRefAction({
    actionId: "step-2",
    command: "type",
    ref: "@s8f3k2p9:e2",
    text: "sk-live-super-secret",
    secret: true,
    nowMs: 1080,
  });
  console.log(`2. Secret --stdin type -> ${r2.disposition} (${r2.commandSummary})`);

  const r3 = await orch.runGuardedShell("rm", ["config.json"]);
  console.log(
    `3. Risky file mutation -> ${r3.disposition} (auto-checkpoint=${r3.checkpointId}, vm=${r3.sandboxName})`,
  );

  const checkDeleted = await orch.currentSandbox!.runCommand("cat", ["config.json"]);
  console.log(`   After mutation cat config.json exitCode=${checkDeleted.exitCode}`);

  await orch.rollback(r3.checkpointId!);
  const checkRestored = await orch.currentSandbox!.runCommand("cat", ["config.json"]);
  console.log(
    `4. Rollback to ${r3.checkpointId} -> restored config.json=${await checkRestored.stdout()}`,
  );
  console.log(`   SHA-256 checkpoint ledger verified: ${orch.verifyCheckpointLedger()}`);
}

async function runBenchmark(): Promise<number> {
  const factory = new InMemorySandboxFactory();
  const cases: Array<{ name: string; expected: GateDispositionCode; run: () => Promise<GateDispositionCode> }> = [];

  for (let i = 0; i < 6; i += 1) {
    cases.push({
      name: `safe-ref-click-${i + 1}`,
      expected: GateDisposition.EXECUTED,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(sampleSnapshot("s1"), 1000);
        return (await o.executeRefAction({ actionId: `a${i}`, command: "click", ref: "@s1:e3", nowMs: 1100 })).disposition;
      },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    cases.push({
      name: `checkpoint-destructive-${i + 1}`,
      expected: GateDisposition.EXECUTED_WITH_CHECKPOINT,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(sampleSnapshot("s1"), 1000);
        return (await o.executeRefAction({ actionId: `d${i}`, command: "click", ref: "@s1:e4", nowMs: 1100 })).disposition;
      },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    cases.push({
      name: `stale-ref-scope-${i + 1}`,
      expected: GateDisposition.BLOCKED_STALE_REF,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(sampleSnapshot("s1"), 1000);
        return (await o.executeRefAction({ actionId: `s${i}`, command: "click", ref: "@sold:e3", nowMs: 1100 })).disposition;
      },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    cases.push({
      name: `stale-snapshot-age-${i + 1}`,
      expected: GateDisposition.BLOCKED_STALE_SNAPSHOT,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(sampleSnapshot("s1"), 1000);
        return (await o.executeRefAction({ actionId: `t${i}`, command: "click", ref: "@s1:e3", nowMs: 5000 })).disposition;
      },
    });
  }
  for (let i = 0; i < 3; i += 1) {
    cases.push({
      name: `blocked-shell-${i + 1}`,
      expected: GateDisposition.BLOCKED_COMMAND_POLICY,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        return (await o.runGuardedShell("rm", ["-rf", "/"])).disposition;
      },
    });
  }
  for (let i = 0; i < 3; i += 1) {
    cases.push({
      name: `openai-computer-call-fusion-${i + 1}`,
      expected: GateDisposition.EXECUTED,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(sampleSnapshot("s1"), 1000);
        const rec = await executeOpenAIComputerCall(
          o,
          { call_id: `oa-${i}`, bound_snapshot_id: "s1", action: { type: "click", x: 150, y: 195 } },
          1050,
        );
        return rec.disposition;
      },
    });
  }

  const t0 = performance.now();
  let passed = 0;
  for (const c of cases) {
    const got = await c.run();
    if (got === c.expected) passed += 1;
  }
  const elapsedMs = performance.now() - t0;
  console.log(`SkySandbox MicroVM CUA Benchmark (${cases.length} scenarios)`);
  console.log(`  Exact disposition accuracy : ${((passed / cases.length) * 100).toFixed(1)}% (${passed}/${cases.length})`);
  console.log(`  Total elapsed              : ${elapsedMs.toFixed(2)} ms (${Math.round((cases.length / elapsedMs) * 1000).toLocaleString()} ops/sec)`);
  return passed === cases.length ? 0 : 1;
}

const cmd = process.argv[2] ?? "demo";
if (cmd === "benchmark") {
  process.exit(await runBenchmark());
} else if (cmd === "mcp") {
  await runStdioMcpServer();
} else {
  await runDemo();
}
