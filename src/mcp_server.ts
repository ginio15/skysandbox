/**
 * Zero-dependency stdio JSON-RPC 2.0 MCP Server for SkySandbox.
 * Exposes 5 tools for agent-desktop v2.7 @ref validation, @vercel/sandbox
 * microVM checkpointing/rollback, and the 24-scenario microVM CUA benchmark.
 */

import { createInterface } from "node:readline";
import { SkySandboxOrchestrator } from "./checkpoint_orchestrator.ts";
import { executeOpenAIComputerCall } from "./cua_bridge.ts";
import { InMemorySandboxFactory } from "./mock_sandbox.ts";
import { sanitizeSnapshotTree } from "./prompt_shield.ts";
import { GateDisposition } from "./types.ts";
import type {
  AgentDesktopSnapshotEnvelope,
  AgentDesktopTreeNode,
  GateDispositionCode,
} from "./types.ts";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: readonly string[];
  };
}

const MCP_PROTOCOL_VERSION = "2024-11-05";
const SERVER_NAME = "skysandbox";
const SERVER_VERSION = "0.3.0";

const TOOLS: readonly McpToolDefinition[] = [
  {
    name: "skysandbox_scan_snapshot",
    description:
      "Scan and sanitize an agent-desktop v2.7 tree for indirect prompt injections, shell exfiltration lures, and Unicode bidi/zero-width spoofing while preserving @ref IDs.",
    inputSchema: {
      type: "object",
      properties: {
        window_title: {
          type: "string",
          description: "Optional foreground window title to scan.",
        },
        tree: {
          type: "object",
          description: "agent-desktop v2.7 root tree node.",
        },
      },
      required: ["tree"],
    },
  },
  {
    name: "skysandbox_snapshot_tree",
    description:
      "Ingest an agent-desktop v2.7 accessibility snapshot envelope into the active microVM orchestrator and return the flattened ETag-scoped @ref map.",
    inputSchema: {
      type: "object",
      properties: {
        snapshot_id: {
          type: "string",
          description: "Snapshot identifier (default: 's8f3k2p9').",
        },
        app: {
          type: "string",
          description: "Application name (default: 'Arc').",
        },
        origin: {
          type: "string",
          description: "Origin URL (default: 'https://vercel.com').",
        },
        timestamp_ms: {
          type: "number",
          description: "Optional observation timestamp in epoch ms.",
        },
        tree: {
          type: "object",
          description: "Optional custom agent-desktop v2.7 root tree node.",
        },
      },
    },
  },
  {
    name: "skysandbox_execute_ref",
    description:
      "Validate and execute an ETag-scoped @ref action (click or type) inside the microVM with automatic pre-destructive snapshot checkpointing and --stdin secret redaction.",
    inputSchema: {
      type: "object",
      properties: {
        action_id: {
          type: "string",
          description: "Unique action identifier.",
        },
        command: {
          type: "string",
          enum: ["click", "type"],
          description: "Desktop action command.",
        },
        ref: {
          type: "string",
          description: "Scoped @ref identifier (e.g., '@s8f3k2p9:e3').",
        },
        text: {
          type: "string",
          description: "Text payload for 'type' commands.",
        },
        secret: {
          type: "boolean",
          description: "When true, passes text via --stdin and redacts argv logs.",
        },
        now_ms: {
          type: "number",
          description: "Optional current timestamp in epoch ms for staleness checks.",
        },
        checkpoint_before_execute: {
          type: "boolean",
          description: "Force a microVM snapshot checkpoint before executing.",
        },
      },
      required: ["command", "ref"],
    },
  },
  {
    name: "skysandbox_checkpoint",
    description:
      "Mint a durable @vercel/sandbox microVM snapshot, append a SHA-256 hash-chained checkpoint record, and transparently resume a fresh microVM from that snapshotId.",
    inputSchema: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Human-readable reason for the checkpoint.",
        },
      },
    },
  },
  {
    name: "skysandbox_rollback",
    description:
      "Roll back the active microVM to any previously recorded checkpointId in a single call and verify the SHA-256 checkpoint ledger.",
    inputSchema: {
      type: "object",
      properties: {
        checkpoint_id: {
          type: "string",
          description: "Checkpoint ID to restore (e.g., 'chk_0001').",
        },
      },
      required: ["checkpoint_id"],
    },
  },
  {
    name: "skysandbox_run_benchmark",
    description:
      "Execute the bundled 24-scenario microVM CUA safety, stale-@ref, shell firewall, and OpenAI computer_call fusion benchmark.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

function buildDefaultSnapshot(
  snapshotId: string = "s8f3k2p9",
  app: string = "Arc",
  origin: string = "https://vercel.com",
  customTree?: AgentDesktopTreeNode,
): AgentDesktopSnapshotEnvelope {
  const tree: AgentDesktopTreeNode = customTree ?? {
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
  };

  return {
    version: "2.7",
    ok: true,
    command: "snapshot",
    data: {
      app,
      snapshot_id: snapshotId,
      origin,
      tree,
    },
  };
}

async function runInternalBenchmark(): Promise<{
  scenarios: number;
  passed: number;
  accuracyPct: number;
  elapsedMs: number;
  opsPerSec: number;
}> {
  const factory = new InMemorySandboxFactory();
  const cases: Array<{
    expected: GateDispositionCode;
    run: () => Promise<GateDispositionCode>;
  }> = [];

  for (let i = 0; i < 6; i += 1) {
    cases.push({
      expected: GateDisposition.EXECUTED,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(buildDefaultSnapshot("s1"), 1000);
        return (
          await o.executeRefAction({
            actionId: `a${i}`,
            command: "click",
            ref: "@s1:e3",
            nowMs: 1100,
          })
        ).disposition;
      },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    cases.push({
      expected: GateDisposition.EXECUTED_WITH_CHECKPOINT,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(buildDefaultSnapshot("s1"), 1000);
        return (
          await o.executeRefAction({
            actionId: `d${i}`,
            command: "click",
            ref: "@s1:e4",
            nowMs: 1100,
          })
        ).disposition;
      },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    cases.push({
      expected: GateDisposition.BLOCKED_STALE_REF,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(buildDefaultSnapshot("s1"), 1000);
        return (
          await o.executeRefAction({
            actionId: `s${i}`,
            command: "click",
            ref: "@sold:e3",
            nowMs: 1100,
          })
        ).disposition;
      },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    cases.push({
      expected: GateDisposition.BLOCKED_STALE_SNAPSHOT,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(buildDefaultSnapshot("s1"), 1000);
        return (
          await o.executeRefAction({
            actionId: `t${i}`,
            command: "click",
            ref: "@s1:e3",
            nowMs: 5000,
          })
        ).disposition;
      },
    });
  }
  for (let i = 0; i < 3; i += 1) {
    cases.push({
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
      expected: GateDisposition.EXECUTED,
      run: async () => {
        const o = new SkySandboxOrchestrator(factory);
        await o.boot();
        o.ingestSnapshot(buildDefaultSnapshot("s1"), 1000);
        const rec = await executeOpenAIComputerCall(
          o,
          {
            call_id: `oa-${i}`,
            bound_snapshot_id: "s1",
            action: { type: "click", x: 150, y: 195 },
          },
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
  const elapsedMs = Math.max(0.01, performance.now() - t0);
  return {
    scenarios: cases.length,
    passed,
    accuracyPct: Number(((passed / cases.length) * 100).toFixed(1)),
    elapsedMs: Number(elapsedMs.toFixed(2)),
    opsPerSec: Math.round((cases.length / elapsedMs) * 1000),
  };
}

export class SkySandboxMCPServer {
  readonly orchestrator: SkySandboxOrchestrator;
  private actionSeq = 0;

  constructor(orchestrator?: SkySandboxOrchestrator) {
    this.orchestrator =
      orchestrator ?? new SkySandboxOrchestrator(new InMemorySandboxFactory());
  }

  private async ensureBooted(): Promise<void> {
    if (!this.orchestrator.currentSandbox || !this.orchestrator.currentSandbox.active) {
      const vm = await this.orchestrator.boot("skysandbox-mcp-vm");
      await vm.writeFiles([
        { path: "config.json", content: '{"env":"production","replicas":6}' },
      ]);
    }
  }

  private toolOk(id: string | number | null, payload: unknown): JsonRpcResponse {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        isError: false,
      },
    };
  }

  private rpcError(
    id: string | number | null,
    code: number,
    message: string,
    data?: unknown,
  ): JsonRpcResponse {
    return {
      jsonrpc: "2.0",
      id,
      error: data === undefined ? { code, message } : { code, message, data },
    };
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    // JSON-RPC notifications omit `id` and expect no response.
    const isNotification = req.id === undefined;
    const id = req.id ?? null;

    if (req.method === "notifications/initialized") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }

    if (req.method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }

    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        },
      };
    }

    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: TOOLS,
        },
      };
    }

    if (req.method === "tools/call") {
      const params = req.params ?? {};
      const toolName = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};

      try {
        switch (toolName) {
          case "skysandbox_scan_snapshot": {
            const tree =
              args.tree && typeof args.tree === "object"
                ? (args.tree as AgentDesktopTreeNode)
                : undefined;
            if (!tree) {
              return this.rpcError(id, -32602, "Invalid params: 'tree' object is required.");
            }
            const windowTitle =
              typeof args.window_title === "string" ? args.window_title : undefined;
            const { tree: sanitizedTree, report } = sanitizeSnapshotTree(tree, windowTitle);
            return this.toolOk(id, {
              clean: report.clean,
              findings: report.findings,
              taintedRefIds: report.taintedRefIds,
              sanitizedTree,
            });
          }

          case "skysandbox_snapshot_tree": {
            await this.ensureBooted();
            const snapshotId =
              typeof args.snapshot_id === "string" && args.snapshot_id.length > 0
                ? args.snapshot_id
                : "s8f3k2p9";
            const app = typeof args.app === "string" ? args.app : "Arc";
            const origin =
              typeof args.origin === "string" ? args.origin : "https://vercel.com";
            const timestampMs =
              typeof args.timestamp_ms === "number" ? args.timestamp_ms : Date.now();
            const customTree =
              args.tree && typeof args.tree === "object"
                ? (args.tree as AgentDesktopTreeNode)
                : undefined;

            const envelope = buildDefaultSnapshot(snapshotId, app, origin, customTree);
            const refMap = this.orchestrator.ingestSnapshot(envelope, timestampMs);
            const refs = Array.from(refMap.byRefId.values()).map((node) => ({
              refId: node.refId,
              role: node.role,
              name: node.name,
              availableActions: node.availableActions,
              bounds: node.bounds,
            }));

            return this.toolOk(id, {
              snapshotId: refMap.snapshotId,
              app: refMap.app,
              origin: refMap.origin,
              timestampMs: refMap.timestampMs,
              stateDigest: refMap.stateDigest,
              nodeCount: refs.length,
              activeSandbox: this.orchestrator.currentSandbox?.name ?? null,
              refs,
            });
          }

          case "skysandbox_execute_ref": {
            await this.ensureBooted();
            const command = args.command;
            const ref = args.ref;
            if ((command !== "click" && command !== "type") || typeof ref !== "string") {
              return this.rpcError(
                id,
                -32602,
                "Invalid params: 'command' ('click'|'type') and 'ref' (string) are required.",
              );
            }
            this.actionSeq += 1;
            const actionId =
              typeof args.action_id === "string" && args.action_id.length > 0
                ? args.action_id
                : `mcp-act-${this.actionSeq}`;
            const receipt = await this.orchestrator.executeRefAction({
              actionId,
              command,
              ref,
              text: typeof args.text === "string" ? args.text : undefined,
              secret: typeof args.secret === "boolean" ? args.secret : undefined,
              nowMs: typeof args.now_ms === "number" ? args.now_ms : undefined,
              checkpointBeforeExecute:
                typeof args.checkpoint_before_execute === "boolean"
                  ? args.checkpoint_before_execute
                  : undefined,
            });
            return this.toolOk(id, receipt);
          }

          case "skysandbox_checkpoint": {
            await this.ensureBooted();
            const reason =
              typeof args.reason === "string" && args.reason.length > 0
                ? args.reason
                : "manual mcp checkpoint";
            const record = await this.orchestrator.createCheckpoint(reason);
            return this.toolOk(id, {
              checkpoint: record,
              activeSandbox: this.orchestrator.currentSandbox?.name ?? null,
              ledgerVerified: this.orchestrator.verifyCheckpointLedger(),
              totalCheckpoints: this.orchestrator.checkpointLedger.length,
            });
          }

          case "skysandbox_rollback": {
            const checkpointId = args.checkpoint_id;
            if (typeof checkpointId !== "string" || checkpointId.length === 0) {
              return this.rpcError(
                id,
                -32602,
                "Invalid params: 'checkpoint_id' (string) is required.",
              );
            }
            const restored = await this.orchestrator.rollback(checkpointId);
            return this.toolOk(id, {
              disposition: GateDisposition.ROLLED_BACK,
              rolledBackTo: checkpointId,
              activeSandbox: restored.name,
              active: restored.active,
              ledgerVerified: this.orchestrator.verifyCheckpointLedger(),
              totalCheckpoints: this.orchestrator.checkpointLedger.length,
            });
          }

          case "skysandbox_run_benchmark": {
            const metrics = await runInternalBenchmark();
            return this.toolOk(id, metrics);
          }

          default:
            return this.rpcError(id, -32602, `Unknown tool: ${toolName}`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return this.rpcError(id, -32000, message);
      }
    }

    if (isNotification) {
      return null;
    }
    return this.rpcError(id, -32601, `Method not found: ${req.method}`);
  }
}

export async function runStdioMcpServer(server?: SkySandboxMCPServer): Promise<void> {
  const instance = server ?? new SkySandboxMCPServer();
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    let req: JsonRpcRequest;
    try {
      req = JSON.parse(line) as JsonRpcRequest;
    } catch {
      const parseErr: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      process.stdout.write(`${JSON.stringify(parseErr)}\n`);
      continue;
    }

    const res = await instance.handleRequest(req);
    if (res !== null) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  }
}
