/**
 * OpenAI Responses `computer_call` & `vercel-labs/agent-browser` bridge for SkySandbox microVMs.
 */

import type { SkySandboxOrchestrator } from "./checkpoint_orchestrator.ts";
import { GateDisposition } from "./types.ts";
import type { ExecutionReceipt, OpenAIComputerCall } from "./types.ts";

/**
 * Translate and execute an OpenAI Responses API `computer_call` inside a guarded
 * `@vercel/sandbox` microVM, resolving pixel hits to `agent-desktop` v2.7 `@ref`s whenever possible.
 */
export async function executeOpenAIComputerCall(
  orchestrator: SkySandboxOrchestrator,
  call: OpenAIComputerCall,
  nowMs: number = Date.now(),
): Promise<ExecutionReceipt> {
  const refMap = orchestrator.currentRefMap;
  if (!refMap || refMap.snapshotId !== call.bound_snapshot_id) {
    return {
      actionId: call.call_id,
      ok: false,
      disposition: GateDisposition.BLOCKED_STALE_SNAPSHOT,
      sandboxName: orchestrator.currentSandbox?.name ?? "<none>",
      snapshotId: refMap?.snapshotId ?? "<none>",
      commandSummary: `openai:${call.action.type}`,
      envelope: {
        version: "2.7",
        ok: false,
        command: call.action.type,
        error: {
          code: "STALE_SNAPSHOT",
          message: `OpenAI computer_call bound to '${call.bound_snapshot_id}', live snapshot is '${refMap?.snapshotId ?? "<none>"}'.`,
          suggestion: "Re-snapshot microVM UI and re-submit computer_call.",
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
      },
      latencyUs: 0,
    };
  }

  const act = call.action;
  if (act.type === "click" || act.type === "double_click") {
    // Hit-test smallest containing AX node in live RefMap to promote pixel click to semantic @ref
    let bestRef: string | null = null;
    let bestArea = Number.POSITIVE_INFINITY;
    for (const node of refMap.byRefId.values()) {
      if (!node.bounds || !node.enabled) continue;
      const b = node.bounds;
      if (act.x >= b.x && act.x <= b.x + b.width && act.y >= b.y && act.y <= b.y + b.height) {
        const area = b.width * b.height;
        if (area < bestArea) {
          bestArea = area;
          bestRef = node.refId;
        }
      }
    }
    if (bestRef) {
      return orchestrator.executeRefAction({
        actionId: call.call_id,
        command: "click",
        ref: bestRef,
        nowMs,
      });
    }
    return orchestrator.runGuardedShell("agent-browser", ["click-xy", String(act.x), String(act.y)]);
  }

  if (act.type === "type") {
    const focused = [...refMap.byRefId.values()].find((n) => n.focused && n.enabled);
    if (focused) {
      return orchestrator.executeRefAction({
        actionId: call.call_id,
        command: "type",
        ref: focused.refId,
        text: act.text,
        secret: act.secret,
        nowMs,
      });
    }
    return orchestrator.runGuardedShell("agent-browser", [
      "type",
      act.secret ? "--stdin" : act.text,
    ]);
  }

  if (act.type === "scroll") {
    return orchestrator.runGuardedShell("agent-browser", [
      "scroll",
      String(act.scroll_x),
      String(act.scroll_y),
    ]);
  }

  if (act.type === "keypress") {
    return orchestrator.runGuardedShell("agent-browser", ["press", ...act.keys]);
  }

  return orchestrator.runGuardedShell("agent-browser", ["wait"]);
}
