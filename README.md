# SkySandbox `v0.3.0`

**Zero-dependency TypeScript microVM orchestrator, `vercel-labs/agent-desktop` v2.7 `@ref` validator, stdio MCP server, and transactional snapshot-rollback runtime for `@vercel/sandbox` Computer-Use Agents.**

> **Live Interactive Playground:** **[Try the `@vercel/sandbox` MicroVM Snapshot & Rollback Playground → `https://ginio15.github.io/skysandbox/`](https://ginio15.github.io/skysandbox/)**

[![Live Playground](https://img.shields.io/badge/Live_Playground-skysandbox-38bdf8.svg)](https://ginio15.github.io/skysandbox/)
[![Node.js 22+](https://img.shields.io/badge/node-22.6+-green.svg)](https://nodejs.org/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict%20%7C%20erasableSyntaxOnly-blue.svg)](tsconfig.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Zero Runtime Deps](https://img.shields.io/badge/dependencies-0-purple.svg)](package.json)

Running autonomous Computer-Use Agents inside Firecracker microVMs (**`@vercel/sandbox`**) with structural accessibility drivers (**`vercel-labs/agent-desktop`** & **`agent-browser`**) and vision models (**OpenAI Responses `computer_call`**) introduces a subtle systems problem:

1. **Snapshot-Stop-Resume Lifecycle:** Taking a `@vercel/sandbox` snapshot stops the active microVM session; orchestrators must seamlessly mint the snapshot, log a tamper-evident checkpoint, and boot a resumed microVM from `{ source: { type: "snapshot", snapshotId } }` before executing risky mutations.
2. **ETag-Scoped `@ref` Enforcement:** Passing a bare `@e8` or stale `@s<old>:e8` reference into an updated desktop tree causes silent misclicks unless validated against the live `RefMap` (`STALE_REF`, `ACTION_UNSUPPORTED`, `{ delivery: "not_delivered", retry: "safe" }`).
3. **Secret Hygiene & Shell Containment:** Agent passwords/API tokens must travel via `--stdin` without appearing in argv logs, while destructive shell patterns (`rm -rf /`, `curl | sh`) must be blocked deterministically.

**SkySandbox** solves all three in pure, zero-runtime-dependency TypeScript ESM (runs natively on Node 22.6+ / 24+ / 25+ via `--experimental-strip-types`).

---

## Transactional MicroVM State Machine

```mermaid
stateDiagram-v2
    [*] --> ActiveMicroVM: Sandbox.create({ name, timeout })
    ActiveMicroVM --> SnapshotIngested: ingestSnapshot(agent-desktop v2.7 tree)
    SnapshotIngested --> ExecutedSafe: Safe @ref / pixel-fused OpenAI computer_call
    SnapshotIngested --> Blocked: STALE_REF / STALE_SNAPSHOT / ORIGIN_BLOCKED / COMMAND_BLOCKED
    SnapshotIngested --> AutoCheckpoint: Risky keyword ('delete', 'rm', 'publish', 'drop')
    AutoCheckpoint --> ResumedMicroVM: sandbox.snapshot() -> SHA-256 Ledger -> Sandbox.create({ source: snapshotId })
    ResumedMicroVM --> ExecutedRisky: Run command inside resumed microVM
    ExecutedRisky --> RestoredMicroVM: orchestrator.rollback(checkpointId) -> 1-call state recovery
```

---

## Quickstart (Zero Dependencies)

```bash
# Run directly with zero install:
npx github:ginio15/skysandbox demo
npx github:ginio15/skysandbox mcp

# Or clone locally:
git clone https://github.com/ginio15/skysandbox.git
cd skysandbox
npm test
npm run demo
npm run benchmark
npm run mcp
```

### MCP Server Setup (`stdio` JSON-RPC 2.0)

`skysandbox v0.3.0` ships a zero-dependency `stdio` MCP server exposing 6 tools (`skysandbox_scan_snapshot`, `skysandbox_snapshot_tree`, `skysandbox_execute_ref`, `skysandbox_checkpoint`, `skysandbox_rollback`, `skysandbox_run_benchmark`) plus a fail-closed `PromptShield` indirect prompt-injection & Unicode spoofing firewall. Add it to Claude Desktop, Cursor, or Antigravity:

```json
{
  "mcpServers": {
    "skysandbox": {
      "command": "npx",
      "args": ["-y", "github:ginio15/skysandbox", "mcp"]
    }
  }
}
```

### Live Demo Output

```text
SkySandbox Transactional MicroVM CUA Demo

1. Safe @ref click -> EXECUTED (agent-desktop click @s8f3k2p9:e3)
2. Secret --stdin type -> EXECUTED (agent-desktop type @s8f3k2p9:e2 --stdin [REDACTED])
3. Risky file mutation -> EXECUTED_WITH_CHECKPOINT (auto-checkpoint=chk_0001, vm=vercel-cua-demo-r1)
   After mutation cat config.json exitCode=1
4. Rollback to chk_0001 -> restored config.json={"env":"production","replicas":6}
   SHA-256 checkpoint ledger verified: true
```

---

## Using with `@vercel/sandbox` in Production

```ts
import { Sandbox } from "@vercel/sandbox";
import { SkySandboxOrchestrator, executeOpenAIComputerCall } from "skysandbox";

const orchestrator = new SkySandboxOrchestrator(Sandbox, {
  allowedOrigins: ["https://vercel.com"],
  autoCheckpointBeforeRisky: true,
  snapshotExpiration: "7d",
});

await orchestrator.boot("prod-cua-session", 5 * 60 * 1000);
orchestrator.ingestSnapshot(agentDesktopSnapshotV27);

// Pixel click from OpenAI Responses `computer_call` automatically fuses to `@ref`
// and auto-checkpoints the Firecracker microVM before clicking any destructive control:
const receipt = await executeOpenAIComputerCall(orchestrator, {
  call_id: "call_991",
  bound_snapshot_id: "s8f3k2p9",
  action: { type: "click", x: 380, y: 215 },
});

if (!receipt.ok && receipt.checkpointId) {
  await orchestrator.rollback(receipt.checkpointId);
}
```

---

## Bundled 24-Scenario MicroVM Benchmark

Measured on Apple Silicon (Node.js v25 native TypeScript execution, zero external dependencies):

| Metric | Measured Result |
|---|---|
| Scenarios evaluated | `24` (`24` passed) |
| Exact disposition accuracy | `100.0%` |
| Total execution time | `1.35 ms` (`~17,836 ops/sec`) |

---

## Companion Ecosystem

- **Python Streaming CUA Control Plane & MCP Server:** [`ginio15/skygate`](https://github.com/ginio15/skygate) (`v0.6.0`) · [Live Playground](https://ginio15.github.io/skygate/) — observation-bound OCC, 128-bit perceptual ROI hashing, CDP & macOS AX bridges, Skydive-style Guidance SVG overlays, and interactive HTML5 trace inspector.
- **2026 CUA Architecture Atlas:** [`ginio15/cua-architecture-atlas`](https://github.com/ginio15/cua-architecture-atlas) · [Live Explorer](https://ginio15.github.io/cua-architecture-atlas/) — systems field guide covering OpenAI Skydive, Vercel Labs, NVIDIA `NOCA`, `trycua`, `UI-TARS-2`, `Holo1.5`, and OSWorld 2.0.

## License

MIT — see [LICENSE](LICENSE).
