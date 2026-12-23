/**
 * Core TypeScript interfaces for @vercel/sandbox microVM orchestration,
 * vercel-labs/agent-desktop v2.7 recursive @ref trees, and OpenAI Responses computer_call.
 */

export interface SandboxWriteFile {
  path: string;
  content: Uint8Array | string;
}

export interface SandboxCommandResult {
  exitCode: number;
  stdout(): Promise<string>;
  stderr(): Promise<string>;
}

export interface SandboxSnapshot {
  id: string;
  createdAtMs: number;
  expiration?: string;
}

export interface SandboxCreateOptions {
  name?: string;
  timeout?: number;
  source?: {
    type: "snapshot";
    snapshotId: string;
  };
}

/**
 * Structural contract matching the official `@vercel/sandbox` `Sandbox` instance.
 * Note: Per `@vercel/sandbox` semantics, calling `snapshot()` stops the active microVM session.
 */
export interface VercelSandboxLike {
  readonly name: string;
  readonly active: boolean;
  writeFiles(files: readonly SandboxWriteFile[]): Promise<void>;
  runCommand(command: string, args?: readonly string[]): Promise<SandboxCommandResult>;
  snapshot(options?: { expiration?: string }): Promise<SandboxSnapshot>;
  stop(): Promise<void>;
}

export interface VercelSandboxFactory {
  create(options?: SandboxCreateOptions): Promise<VercelSandboxLike>;
}

export interface BoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Recursive accessibility node matching `vercel-labs/agent-desktop` contract v2.7. */
export interface AgentDesktopTreeNode {
  role: string;
  name?: string;
  ref_id: string;
  available_actions?: readonly string[];
  enabled?: boolean;
  focused?: boolean;
  bounds?: BoundsRect;
  children?: readonly AgentDesktopTreeNode[];
}

export interface AgentDesktopSnapshotEnvelope {
  version: "2.6" | "2.7";
  ok: true;
  command: "snapshot";
  data: {
    app: string;
    snapshot_id: string;
    ref_count?: number;
    complete?: boolean;
    origin?: string;
    tree: AgentDesktopTreeNode;
  };
}

export interface DeliveryDisposition {
  delivery: "delivered_unverified" | "not_delivered";
  retry: "safe" | "unsafe";
}

export interface AgentDesktopResultEnvelope {
  version: "2.7";
  ok: boolean;
  command: string;
  data?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
    suggestion: string;
    disposition: DeliveryDisposition;
  };
}

export interface FlattenedRefNode {
  refId: string;
  localRef: string;
  snapshotPrefix: string | null;
  role: string;
  name: string;
  enabled: boolean;
  focused: boolean;
  availableActions: readonly string[];
  bounds?: BoundsRect;
}

export interface RefMap {
  snapshotId: string;
  app: string;
  origin?: string;
  timestampMs: number;
  stateDigest: string;
  byRefId: ReadonlyMap<string, FlattenedRefNode>;
  byLocalRef: ReadonlyMap<string, FlattenedRefNode>;
}

export type OpenAIComputerAction =
  | { type: "click"; button?: "left" | "right" | "middle"; x: number; y: number }
  | { type: "double_click"; x: number; y: number }
  | { type: "type"; text: string; secret?: boolean }
  | { type: "keypress"; keys: readonly string[] }
  | { type: "scroll"; x?: number; y?: number; scroll_x: number; scroll_y: number }
  | { type: "wait" };

export interface OpenAIComputerCall {
  call_id: string;
  bound_snapshot_id: string;
  action: OpenAIComputerAction;
  intent?: string;
}

export const GateDisposition = {
  EXECUTED: "EXECUTED",
  EXECUTED_WITH_CHECKPOINT: "EXECUTED_WITH_CHECKPOINT",
  BLOCKED_STALE_REF: "BLOCKED_STALE_REF",
  BLOCKED_STALE_SNAPSHOT: "BLOCKED_STALE_SNAPSHOT",
  BLOCKED_ORIGIN_POLICY: "BLOCKED_ORIGIN_POLICY",
  BLOCKED_COMMAND_POLICY: "BLOCKED_COMMAND_POLICY",
  BLOCKED_ACTION_UNSUPPORTED: "BLOCKED_ACTION_UNSUPPORTED",
  BLOCKED_PROMPT_INJECTION: "BLOCKED_PROMPT_INJECTION",
  ROLLED_BACK: "ROLLED_BACK",
} as const;

export type GateDispositionCode = (typeof GateDisposition)[keyof typeof GateDisposition];

export interface SandboxPolicy {
  maxObservationAgeMs: number;
  allowedOrigins: readonly string[];
  blockedShellPatterns: readonly string[];
  checkpointKeywords: readonly string[];
  snapshotExpiration: string;
  autoCheckpointBeforeRisky: boolean;
}

export interface CheckpointRecord {
  seq: number;
  checkpointId: string;
  snapshotId: string;
  reason: string;
  timestampMs: number;
  prevHash: string;
  recordHash: string;
}

export interface ExecutionReceipt {
  actionId: string;
  ok: boolean;
  disposition: GateDispositionCode;
  sandboxName: string;
  snapshotId: string;
  checkpointId?: string;
  commandSummary: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  envelope: AgentDesktopResultEnvelope;
  latencyUs: number;
}
