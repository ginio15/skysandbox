/**
 * ETag-scoped RefMap flattening & deterministic validation compatible with
 * `vercel-labs/agent-desktop` contract v2.7 (`@s8f3k2p9:e8`).
 */

import { createHash } from "node:crypto";
import type {
  AgentDesktopResultEnvelope,
  AgentDesktopSnapshotEnvelope,
  AgentDesktopTreeNode,
  FlattenedRefNode,
  RefMap,
} from "./types.ts";

function parsePrefixAndLocal(refId: string): { prefix: string | null; local: string } {
  const trimmed = refId.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx !== -1) {
    return {
      prefix: trimmed.slice(0, colonIdx),
      local: "@" + trimmed.slice(colonIdx + 1).replace(/^@+/, ""),
    };
  }
  return {
    prefix: null,
    local: trimmed.startsWith("@") ? trimmed : `@${trimmed}`,
  };
}

/** Recursively flatten an `agent-desktop` v2.7 `data.tree` into an indexed RefMap with SHA-256 digest. */
export function buildRefMap(
  envelope: AgentDesktopSnapshotEnvelope,
  timestampMs: number = Date.now(),
): RefMap {
  const byRefId = new Map<string, FlattenedRefNode>();
  const byLocalRef = new Map<string, FlattenedRefNode>();
  const canonicalForHash: Array<Record<string, unknown>> = [];

  const visit = (node: AgentDesktopTreeNode): void => {
    const { prefix, local } = parsePrefixAndLocal(node.ref_id);
    const flattened: FlattenedRefNode = {
      refId: node.ref_id,
      localRef: local,
      snapshotPrefix: prefix,
      role: node.role.toLowerCase(),
      name: (node.name ?? "").trim(),
      enabled: node.enabled ?? true,
      focused: node.focused ?? false,
      availableActions: node.available_actions ?? [],
      bounds: node.bounds,
    };
    byRefId.set(flattened.refId, flattened);
    byLocalRef.set(flattened.localRef, flattened);
    canonicalForHash.push({
      refId: flattened.refId,
      role: flattened.role,
      name: flattened.name,
      enabled: flattened.enabled,
      bounds: flattened.bounds ?? null,
    });
    for (const child of node.children ?? []) {
      visit(child);
    }
  };

  visit(envelope.data.tree);

  const stateDigest = createHash("sha256")
    .update(
      JSON.stringify({
        app: envelope.data.app,
        snapshot_id: envelope.data.snapshot_id,
        origin: envelope.data.origin ?? "",
        nodes: canonicalForHash,
      }),
    )
    .digest("hex");

  return {
    snapshotId: envelope.data.snapshot_id,
    app: envelope.data.app,
    origin: envelope.data.origin,
    timestampMs,
    stateDigest,
    byRefId,
    byLocalRef,
  };
}

export interface RefValidationResult {
  ok: boolean;
  node?: FlattenedRefNode;
  errorEnvelope?: AgentDesktopResultEnvelope;
}

/**
 * Validate a snapshot-qualified ref (e.g. `@s8f3k2p9:e8`) against the live `RefMap`.
 * Mirrors `vercel-labs/agent-desktop` v2.7 `STALE_REF` / `INVALID_ARGS` error contracts.
 */
export function validateScopedRef(
  targetRef: string,
  refMap: RefMap,
  command: string,
  requiredAction?: string,
): RefValidationResult {
  const cleaned = targetRef.trim();
  const { prefix } = parsePrefixAndLocal(cleaned);

  // Enforce snapshot-qualified prefix matching `agent-desktop` v2.7 strictness
  if (prefix === null) {
    return {
      ok: false,
      errorEnvelope: {
        version: "2.7",
        ok: false,
        command,
        error: {
          code: "INVALID_ARGS",
          message: `Bare reference '${cleaned}' lacks snapshot scope '@${refMap.snapshotId}:...'`,
          suggestion: `Pass a snapshot-qualified ref from snapshot '${refMap.snapshotId}' (e.g. '@${refMap.snapshotId}:${cleaned.replace(/^@/, "")}').`,
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
      },
    };
  }

  const expectedPrefix = refMap.snapshotId.startsWith("@")
    ? refMap.snapshotId
    : `@${refMap.snapshotId}`;
  if (prefix !== expectedPrefix) {
    return {
      ok: false,
      errorEnvelope: {
        version: "2.7",
        ok: false,
        command,
        error: {
          code: "STALE_REF",
          message: `${cleaned} belongs to snapshot '${prefix}', but live snapshot is '${expectedPrefix}'`,
          suggestion: "Re-run a snapshot to obtain fresh refs, then retry with the new ref.",
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
      },
    };
  }

  const node = refMap.byRefId.get(cleaned);
  if (!node) {
    return {
      ok: false,
      errorEnvelope: {
        version: "2.7",
        ok: false,
        command,
        error: {
          code: "STALE_REF",
          message: `${cleaned} not found in current RefMap`,
          suggestion: "Re-run a snapshot to obtain fresh refs, then retry with the new ref.",
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
      },
    };
  }

  if (!node.enabled) {
    return {
      ok: false,
      errorEnvelope: {
        version: "2.7",
        ok: false,
        command,
        error: {
          code: "STALE_REF",
          message: `Element ${cleaned} ('${node.name || node.role}') is currently disabled`,
          suggestion: "Wait for element to become enabled or re-snapshot UI state.",
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
      },
    };
  }

  if (requiredAction && node.availableActions.length > 0) {
    const allowed = node.availableActions.map((a) => a.toLowerCase());
    if (!allowed.includes(requiredAction.toLowerCase())) {
      return {
        ok: false,
        errorEnvelope: {
          version: "2.7",
          ok: false,
          command,
          error: {
            code: "ACTION_UNSUPPORTED",
            message: `Element ${cleaned} ('${node.name || node.role}') does not support '${requiredAction}' (supported: ${node.availableActions.join(", ")})`,
            suggestion: "Choose a supported action or target an interactive child control.",
            disposition: { delivery: "not_delivered", retry: "safe" },
          },
        },
      };
    }
  }

  return { ok: true, node };
}
