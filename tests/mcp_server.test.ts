import assert from "node:assert/strict";
import test from "node:test";
import { SkySandboxMCPServer } from "../src/mcp_server.ts";
import { GateDisposition } from "../src/types.ts";

function parseToolPayload(res: { result?: unknown }): Record<string, unknown> {
  const result = res.result as { content: Array<{ type: string; text: string }>; isError: boolean };
  assert.equal(result.isError, false);
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

test("MCP server handles initialize, ping, notifications, and tools/list", async () => {
  const server = new SkySandboxMCPServer();

  const init = await server.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05" },
  });
  assert.ok(init);
  assert.equal(init.id, 1);
  const initResult = init.result as {
    protocolVersion: string;
    serverInfo: { name: string; version: string };
  };
  assert.equal(initResult.protocolVersion, "2024-11-05");
  assert.equal(initResult.serverInfo.name, "skysandbox");
  assert.equal(initResult.serverInfo.version, "0.3.0");

  const notif = await server.handleRequest({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notif, null);

  const list = await server.handleRequest({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  assert.ok(list);
  const tools = (list.result as { tools: Array<{ name: string }> }).tools;
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      "skysandbox_scan_snapshot",
      "skysandbox_snapshot_tree",
      "skysandbox_execute_ref",
      "skysandbox_checkpoint",
      "skysandbox_rollback",
      "skysandbox_run_benchmark",
    ],
  );
});

test("MCP server executes all 5 tools end-to-end including checkpoint and rollback", async () => {
  const server = new SkySandboxMCPServer();

  // 1. skysandbox_snapshot_tree
  const snapRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 10,
    method: "tools/call",
    params: {
      name: "skysandbox_snapshot_tree",
      arguments: {
        snapshot_id: "s99",
        origin: "https://vercel.com",
        timestamp_ms: 1000,
      },
    },
  });
  assert.ok(snapRes);
  const snapPayload = parseToolPayload(snapRes);
  assert.equal(snapPayload.snapshotId, "s99");
  assert.equal(snapPayload.nodeCount, 4);

  // 2. skysandbox_execute_ref (safe click + destructive click + stale ref)
  const safeRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: {
      name: "skysandbox_execute_ref",
      arguments: {
        command: "click",
        ref: "@s99:e3",
        now_ms: 1050,
      },
    },
  });
  assert.ok(safeRes);
  assert.equal(parseToolPayload(safeRes).disposition, GateDisposition.EXECUTED);

  const destRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 12,
    method: "tools/call",
    params: {
      name: "skysandbox_execute_ref",
      arguments: {
        command: "click",
        ref: "@s99:e4",
        now_ms: 1100,
      },
    },
  });
  assert.ok(destRes);
  const destPayload = parseToolPayload(destRes);
  assert.equal(destPayload.disposition, GateDisposition.EXECUTED_WITH_CHECKPOINT);
  assert.equal(destPayload.checkpointId, "chk_0001");

  const staleRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 13,
    method: "tools/call",
    params: {
      name: "skysandbox_execute_ref",
      arguments: {
        command: "click",
        ref: "@sold:e3",
        now_ms: 1120,
      },
    },
  });
  assert.ok(staleRes);
  assert.equal(parseToolPayload(staleRes).disposition, GateDisposition.BLOCKED_STALE_REF);

  // 3. skysandbox_checkpoint
  const chkRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 14,
    method: "tools/call",
    params: {
      name: "skysandbox_checkpoint",
      arguments: { reason: "before migration" },
    },
  });
  assert.ok(chkRes);
  const chkPayload = parseToolPayload(chkRes);
  assert.equal(chkPayload.ledgerVerified, true);
  assert.equal(chkPayload.totalCheckpoints, 2);

  // 4. skysandbox_rollback
  const rbRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 15,
    method: "tools/call",
    params: {
      name: "skysandbox_rollback",
      arguments: { checkpoint_id: "chk_0001" },
    },
  });
  assert.ok(rbRes);
  const rbPayload = parseToolPayload(rbRes);
  assert.equal(rbPayload.disposition, GateDisposition.ROLLED_BACK);
  assert.equal(rbPayload.rolledBackTo, "chk_0001");
  assert.equal(rbPayload.activeSandbox, "rollback-chk_0001");
  assert.equal(rbPayload.ledgerVerified, true);

  // 5. skysandbox_run_benchmark
  const benchRes = await server.handleRequest({
    jsonrpc: "2.0",
    id: 16,
    method: "tools/call",
    params: {
      name: "skysandbox_run_benchmark",
      arguments: {},
    },
  });
  assert.ok(benchRes);
  const benchPayload = parseToolPayload(benchRes);
  assert.equal(benchPayload.scenarios, 24);
  assert.equal(benchPayload.passed, 24);
  assert.equal(benchPayload.accuracyPct, 100);
});

test("MCP server returns JSON-RPC errors for unknown methods, unknown tools, and invalid params", async () => {
  const server = new SkySandboxMCPServer();

  const unknownMethod = await server.handleRequest({
    jsonrpc: "2.0",
    id: 20,
    method: "resources/read",
  });
  assert.ok(unknownMethod);
  assert.equal(unknownMethod.error?.code, -32601);

  const unknownTool = await server.handleRequest({
    jsonrpc: "2.0",
    id: 21,
    method: "tools/call",
    params: { name: "nonexistent_tool", arguments: {} },
  });
  assert.ok(unknownTool);
  assert.equal(unknownTool.error?.code, -32602);

  const badRollback = await server.handleRequest({
    jsonrpc: "2.0",
    id: 22,
    method: "tools/call",
    params: { name: "skysandbox_rollback", arguments: { checkpoint_id: "chk_9999" } },
  });
  assert.ok(badRollback);
  assert.equal(badRollback.error?.code, -32000);
});
