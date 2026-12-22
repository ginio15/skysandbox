import assert from "node:assert/strict";
import test from "node:test";
import { buildRefMap, validateScopedRef } from "../src/ref_map.ts";
import type { AgentDesktopSnapshotEnvelope } from "../src/types.ts";

const SAMPLE_ENVELOPE: AgentDesktopSnapshotEnvelope = {
  version: "2.7",
  ok: true,
  command: "snapshot",
  data: {
    app: "Finder",
    snapshot_id: "s8f3k2p9",
    origin: "https://vercel.com",
    tree: {
      role: "window",
      name: "Documents",
      ref_id: "@s8f3k2p9:e1",
      available_actions: ["Focus"],
      bounds: { x: 0, y: 0, width: 1000, height: 700 },
      children: [
        {
          role: "treeitem",
          name: "Reports",
          ref_id: "@s8f3k2p9:e8",
          available_actions: ["Click", "Focus"],
          bounds: { x: 40, y: 120, width: 200, height: 30 },
        },
        {
          role: "button",
          name: "Locked Action",
          ref_id: "@s8f3k2p9:e9",
          enabled: false,
          available_actions: ["Click"],
          bounds: { x: 260, y: 120, width: 140, height: 30 },
        },
      ],
    },
  },
};

test("buildRefMap recursively flattens agent-desktop v2.7 tree and hashes state", () => {
  const map = buildRefMap(SAMPLE_ENVELOPE, 1000);
  assert.equal(map.snapshotId, "s8f3k2p9");
  assert.equal(map.byRefId.size, 3);
  assert.equal(map.stateDigest.length, 64);
  assert.equal(map.byRefId.get("@s8f3k2p9:e8")?.name, "Reports");
});

test("validateScopedRef enforces ETag prefix, enabled state, and available_actions", () => {
  const map = buildRefMap(SAMPLE_ENVELOPE, 1000);

  const ok = validateScopedRef("@s8f3k2p9:e8", map, "click", "Click");
  assert.equal(ok.ok, true);
  assert.equal(ok.node?.name, "Reports");

  const bare = validateScopedRef("@e8", map, "click", "Click");
  assert.equal(bare.ok, false);
  assert.equal(bare.errorEnvelope?.error?.code, "INVALID_ARGS");
  assert.equal(bare.errorEnvelope?.error?.disposition.retry, "safe");

  const staleScope = validateScopedRef("@sdeadbeef:e8", map, "click", "Click");
  assert.equal(staleScope.ok, false);
  assert.equal(staleScope.errorEnvelope?.error?.code, "STALE_REF");

  const disabled = validateScopedRef("@s8f3k2p9:e9", map, "click", "Click");
  assert.equal(disabled.ok, false);
  assert.equal(disabled.errorEnvelope?.error?.code, "STALE_REF");

  const unsupported = validateScopedRef("@s8f3k2p9:e1", map, "click", "Click");
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.errorEnvelope?.error?.code, "ACTION_UNSUPPORTED");
});
