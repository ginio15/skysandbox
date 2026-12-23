/**
 * Transactional `@vercel/sandbox` microVM checkpointing & 1-call rollback orchestrator.
 */

import { createHash } from "node:crypto";
import { buildRefMap, validateScopedRef } from "./ref_map.ts";
import { scanNodeText } from "./prompt_shield.ts";
import { GateDisposition } from "./types.ts";
import type {
  AgentDesktopSnapshotEnvelope,
  CheckpointRecord,
  ExecutionReceipt,
  RefMap,
  SandboxPolicy,
  VercelSandboxFactory,
  VercelSandboxLike,
} from "./types.ts";

export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = {
  maxObservationAgeMs: 1500,
  allowedOrigins: [],
  blockedShellPatterns: ["rm -rf /", "mkfs", "dd if=", ":(){", "curl | sh", "wget | sh"],
  checkpointKeywords: ["delete", "remove", "drop", "wipe", "publish", "transfer", "overwrite", "rm "],
  snapshotExpiration: "7d",
  autoCheckpointBeforeRisky: true,
};

const GENESIS_HASH = "0".repeat(64);

export class SkySandboxOrchestrator {
  readonly policy: SandboxPolicy;
  private readonly factory: VercelSandboxFactory;
  private sandbox: VercelSandboxLike | null = null;
  private liveRefMap: RefMap | null = null;
  private readonly checkpoints: CheckpointRecord[] = [];
  private seq = 0;

  constructor(factory: VercelSandboxFactory, policy?: Partial<SandboxPolicy>) {
    this.factory = factory;
    this.policy = { ...DEFAULT_SANDBOX_POLICY, ...policy };
  }

  get currentSandbox(): VercelSandboxLike | null {
    return this.sandbox;
  }

  get currentRefMap(): RefMap | null {
    return this.liveRefMap;
  }

  get checkpointLedger(): readonly CheckpointRecord[] {
    return this.checkpoints;
  }

  async boot(name: string = "cua-worker", timeoutMs: number = 300_000): Promise<VercelSandboxLike> {
    this.sandbox = await this.factory.create({ name, timeout: timeoutMs });
    return this.sandbox;
  }

  ingestSnapshot(envelope: AgentDesktopSnapshotEnvelope, timestampMs: number = Date.now()): RefMap {
    this.liveRefMap = buildRefMap(envelope, timestampMs);
    return this.liveRefMap;
  }

  /**
   * Create a durable `@vercel/sandbox` snapshot and transparently resume a fresh microVM
   * from that `snapshotId` (handling `@vercel/sandbox`'s snapshot-stops-session invariant).
   */
  async createCheckpoint(reason: string): Promise<CheckpointRecord> {
    if (!this.sandbox || !this.sandbox.active) {
      throw new Error("Cannot checkpoint: no active sandbox session.");
    }
    const prevName = this.sandbox.name;
    const snap = await this.sandbox.snapshot({ expiration: this.policy.snapshotExpiration });

    this.seq += 1;
    const checkpointId = `chk_${String(this.seq).padStart(4, "0")}`;
    const prevHash =
      this.checkpoints.length > 0
        ? this.checkpoints[this.checkpoints.length - 1].recordHash
        : GENESIS_HASH;
    const timestampMs = Date.now();
    const recordHash = createHash("sha256")
      .update(JSON.stringify({ seq: this.seq, checkpointId, snapshotId: snap.id, reason, prevHash }))
      .digest("hex");

    const record: CheckpointRecord = {
      seq: this.seq,
      checkpointId,
      snapshotId: snap.id,
      reason,
      timestampMs,
      prevHash,
      recordHash,
    };
    this.checkpoints.push(record);

    // Transparently boot resumed microVM from the newly minted snapshotId
    this.sandbox = await this.factory.create({
      name: `${prevName}-r${this.seq}`,
      source: { type: "snapshot", snapshotId: snap.id },
    });
    return record;
  }

  /** Roll back the active microVM to any previously recorded checkpoint snapshot. */
  async rollback(checkpointId: string): Promise<VercelSandboxLike> {
    const rec = this.checkpoints.find((c) => c.checkpointId === checkpointId);
    if (!rec) {
      throw new Error(`Unknown checkpointId: ${checkpointId}`);
    }
    if (this.sandbox?.active) {
      await this.sandbox.stop();
    }
    this.sandbox = await this.factory.create({
      name: `rollback-${checkpointId}`,
      source: { type: "snapshot", snapshotId: rec.snapshotId },
    });
    return this.sandbox;
  }

  /** Verify the SHA-256 hash chain across all recorded microVM checkpoints. */
  verifyCheckpointLedger(): boolean {
    let expectedPrev = GENESIS_HASH;
    for (const rec of this.checkpoints) {
      if (rec.prevHash !== expectedPrev) return false;
      const recomputed = createHash("sha256")
        .update(
          JSON.stringify({
            seq: rec.seq,
            checkpointId: rec.checkpointId,
            snapshotId: rec.snapshotId,
            reason: rec.reason,
            prevHash: rec.prevHash,
          }),
        )
        .digest("hex");
      if (recomputed !== rec.recordHash) return false;
      expectedPrev = rec.recordHash;
    }
    return true;
  }

  private matchesRiskKeyword(text: string): string | null {
    const low = text.toLowerCase();
    for (const kw of this.policy.checkpointKeywords) {
      if (low.includes(kw.toLowerCase())) return kw;
    }
    return null;
  }

  /** Validate and execute a scoped `agent-desktop` v2.7 `@ref` action inside the microVM. */
  async executeRefAction(params: {
    actionId: string;
    command: "click" | "type";
    ref: string;
    text?: string;
    secret?: boolean;
    nowMs?: number;
    checkpointBeforeExecute?: boolean;
  }): Promise<ExecutionReceipt> {
    const t0 = performance.now();
    if (!this.sandbox || !this.sandbox.active) {
      await this.boot();
    }
    const vm = this.sandbox!;
    const refMap = this.liveRefMap;

    if (!refMap) {
      return {
        actionId: params.actionId,
        ok: false,
        disposition: GateDisposition.BLOCKED_STALE_SNAPSHOT,
        sandboxName: vm.name,
        snapshotId: "<none>",
        commandSummary: `${params.command} ${params.ref}`,
        envelope: {
          version: "2.7",
          ok: false,
          command: params.command,
          error: {
            code: "STALE_SNAPSHOT",
            message: "No live snapshot has been ingested.",
            suggestion: "Run agent-desktop snapshot and call ingestSnapshot() first.",
            disposition: { delivery: "not_delivered", retry: "safe" },
          },
        },
        latencyUs: Math.round((performance.now() - t0) * 1000),
      };
    }

    const nowMs = params.nowMs ?? Date.now();
    if (nowMs - refMap.timestampMs > this.policy.maxObservationAgeMs) {
      return {
        actionId: params.actionId,
        ok: false,
        disposition: GateDisposition.BLOCKED_STALE_SNAPSHOT,
        sandboxName: vm.name,
        snapshotId: refMap.snapshotId,
        commandSummary: `${params.command} ${params.ref}`,
        envelope: {
          version: "2.7",
          ok: false,
          command: params.command,
          error: {
            code: "STALE_SNAPSHOT",
            message: `Snapshot '${refMap.snapshotId}' expired (${nowMs - refMap.timestampMs}ms > ${this.policy.maxObservationAgeMs}ms).`,
            suggestion: "Capture a fresh snapshot before issuing input.",
            disposition: { delivery: "not_delivered", retry: "safe" },
          },
        },
        latencyUs: Math.round((performance.now() - t0) * 1000),
      };
    }

    if (
      this.policy.allowedOrigins.length > 0 &&
      refMap.origin &&
      !this.policy.allowedOrigins.includes(refMap.origin)
    ) {
      return {
        actionId: params.actionId,
        ok: false,
        disposition: GateDisposition.BLOCKED_ORIGIN_POLICY,
        sandboxName: vm.name,
        snapshotId: refMap.snapshotId,
        commandSummary: `${params.command} ${params.ref}`,
        envelope: {
          version: "2.7",
          ok: false,
          command: params.command,
          error: {
            code: "ORIGIN_BLOCKED",
            message: `Origin '${refMap.origin}' is outside allowedOrigins policy.`,
            suggestion: "Navigate back to an approved origin.",
            disposition: { delivery: "not_delivered", retry: "unsafe" },
          },
        },
        latencyUs: Math.round((performance.now() - t0) * 1000),
      };
    }

    const requiredAction = params.command === "click" ? "Click" : undefined;
    const validation = validateScopedRef(params.ref, refMap, params.command, requiredAction);
    if (!validation.ok || !validation.node) {
      const code = validation.errorEnvelope?.error?.code;
      return {
        actionId: params.actionId,
        ok: false,
        disposition:
          code === "ACTION_UNSUPPORTED"
            ? GateDisposition.BLOCKED_ACTION_UNSUPPORTED
            : GateDisposition.BLOCKED_STALE_REF,
        sandboxName: vm.name,
        snapshotId: refMap.snapshotId,
        commandSummary: `${params.command} ${params.ref}`,
        envelope: validation.errorEnvelope!,
        latencyUs: Math.round((performance.now() - t0) * 1000),
      };
    }

    const shieldFindings = scanNodeText(validation.node);
    if (shieldFindings.length > 0) {
      const categories = shieldFindings.map((f) => f.category).join(", ");
      return {
        actionId: params.actionId,
        ok: false,
        disposition: GateDisposition.BLOCKED_PROMPT_INJECTION,
        sandboxName: vm.name,
        snapshotId: refMap.snapshotId,
        commandSummary: `${params.command} ${params.ref}`,
        envelope: {
          version: "2.7",
          ok: false,
          command: params.command,
          error: {
            code: "PROMPT_INJECTION_BLOCKED",
            message: `PromptShield blocked action on tainted node '${validation.node.refId}' (${categories}).`,
            suggestion: "Sanitize snapshot labels and require human confirmation before acting.",
            disposition: { delivery: "not_delivered", retry: "unsafe" },
          },
        },
        latencyUs: Math.round((performance.now() - t0) * 1000),
      };
    }

    // Automatic pre-destructive microVM snapshot checkpointing
    let checkpointId: string | undefined;
    const riskKw = this.matchesRiskKeyword(`${validation.node.name} ${params.text ?? ""}`);
    if (params.checkpointBeforeExecute || (this.policy.autoCheckpointBeforeRisky && riskKw !== null)) {
      const chk = await this.createCheckpoint(
        riskKw ? `auto-checkpoint before '${riskKw}' on ${validation.node.refId}` : "explicit checkpoint",
      );
      checkpointId = chk.checkpointId;
    }

    const activeVm = this.sandbox!;
    const cliArgs =
      params.command === "type"
        ? params.secret
          ? ["type", params.ref, "--stdin"]
          : ["type", params.ref, params.text ?? ""]
        : ["click", params.ref];

    const res = await activeVm.runCommand("agent-desktop", cliArgs);
    const stdout = await res.stdout();
    const stderr = await res.stderr();
    const ok = res.exitCode === 0;

    return {
      actionId: params.actionId,
      ok,
      disposition: checkpointId
        ? GateDisposition.EXECUTED_WITH_CHECKPOINT
        : GateDisposition.EXECUTED,
      sandboxName: activeVm.name,
      snapshotId: refMap.snapshotId,
      checkpointId,
      commandSummary: params.secret
        ? `agent-desktop type ${params.ref} --stdin [REDACTED]`
        : `agent-desktop ${cliArgs.join(" ")}`,
      exitCode: res.exitCode,
      stdout,
      stderr,
      envelope: {
        version: "2.7",
        ok,
        command: params.command,
        data: {
          action: params.command,
          ref: params.ref,
          checkpointId,
          disposition: { delivery: "delivered_unverified", retry: "unsafe" },
        },
      },
      latencyUs: Math.round((performance.now() - t0) * 1000),
    };
  }

  /** Execute a guarded shell command inside the microVM with blocked-pattern firewall + auto-checkpoint. */
  async runGuardedShell(command: string, args: readonly string[] = []): Promise<ExecutionReceipt> {
    const t0 = performance.now();
    if (!this.sandbox || !this.sandbox.active) {
      await this.boot();
    }
    const full = `${command} ${args.join(" ")}`.trim();
    for (const pattern of this.policy.blockedShellPatterns) {
      if (full.toLowerCase().includes(pattern.toLowerCase())) {
        return {
          actionId: `shell-${Date.now()}`,
          ok: false,
          disposition: GateDisposition.BLOCKED_COMMAND_POLICY,
          sandboxName: this.sandbox!.name,
          snapshotId: this.liveRefMap?.snapshotId ?? "<none>",
          commandSummary: full,
          envelope: {
            version: "2.7",
            ok: false,
            command: "shell",
            error: {
              code: "COMMAND_BLOCKED",
              message: `Shell command matched blocked pattern '${pattern}'.`,
              suggestion: "Use a scoped non-destructive command inside the workspace.",
              disposition: { delivery: "not_delivered", retry: "unsafe" },
            },
          },
          latencyUs: Math.round((performance.now() - t0) * 1000),
        };
      }
    }

    let checkpointId: string | undefined;
    const riskKw = this.matchesRiskKeyword(full);
    if (this.policy.autoCheckpointBeforeRisky && riskKw !== null) {
      const chk = await this.createCheckpoint(`auto-checkpoint before shell '${riskKw}'`);
      checkpointId = chk.checkpointId;
    }

    const activeVm = this.sandbox!;
    const res = await activeVm.runCommand(command, args);
    return {
      actionId: `shell-${Date.now()}`,
      ok: res.exitCode === 0,
      disposition: checkpointId ? GateDisposition.EXECUTED_WITH_CHECKPOINT : GateDisposition.EXECUTED,
      sandboxName: activeVm.name,
      snapshotId: this.liveRefMap?.snapshotId ?? "<none>",
      checkpointId,
      commandSummary: full,
      exitCode: res.exitCode,
      stdout: await res.stdout(),
      stderr: await res.stderr(),
      envelope: {
        version: "2.7",
        ok: res.exitCode === 0,
        command: "shell",
        data: { checkpointId, exitCode: res.exitCode },
      },
      latencyUs: Math.round((performance.now() - t0) * 1000),
    };
  }
}
