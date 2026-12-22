/**
 * Deterministic in-memory `@vercel/sandbox` microVM emulator for zero-network CI & local testing.
 * Faithfully reproduces `@vercel/sandbox`'s snapshot-stops-session + resume-from-snapshotId lifecycle.
 */

import type {
  SandboxCommandResult,
  SandboxCreateOptions,
  SandboxSnapshot,
  SandboxWriteFile,
  VercelSandboxFactory,
  VercelSandboxLike,
} from "./types.ts";

interface SnapshotImage {
  id: string;
  files: Map<string, string>;
  createdAtMs: number;
  expiration?: string;
}

export class InMemoryMockSandbox implements VercelSandboxLike {
  readonly name: string;
  private _active: boolean = true;
  readonly files: Map<string, string>;
  readonly commandLog: Array<{ command: string; args: readonly string[] }> = [];
  private readonly snapshotStore: Map<string, SnapshotImage>;
  private readonly nextSnapId: () => string;

  constructor(
    name: string,
    initialFiles: Map<string, string>,
    snapshotStore: Map<string, SnapshotImage>,
    nextSnapId: () => string,
  ) {
    this.name = name;
    this.files = new Map(initialFiles);
    this.snapshotStore = snapshotStore;
    this.nextSnapId = nextSnapId;
  }

  get active(): boolean {
    return this._active;
  }

  private assertActive(): void {
    if (!this._active) {
      throw new Error(`Sandbox '${this.name}' is stopped and cannot accept commands.`);
    }
  }

  async writeFiles(files: readonly SandboxWriteFile[]): Promise<void> {
    this.assertActive();
    for (const file of files) {
      const text =
        typeof file.content === "string"
          ? file.content
          : Buffer.from(file.content).toString("utf8");
      this.files.set(file.path, text);
    }
  }

  async runCommand(command: string, args: readonly string[] = []): Promise<SandboxCommandResult> {
    this.assertActive();
    this.commandLog.push({ command, args: [...args] });

    let exitCode = 0;
    let out = "";
    let err = "";

    if (command === "rm" && args.length > 0) {
      const target = args[args.length - 1];
      this.files.delete(target);
      out = `removed '${target}'`;
    } else if (command === "cat" && args.length > 0) {
      const val = this.files.get(args[0]);
      if (val === undefined) {
        exitCode = 1;
        err = `cat: ${args[0]}: No such file`;
      } else {
        out = val;
      }
    } else if (command === "agent-desktop" || command === "agent-browser") {
      out = JSON.stringify({
        version: "2.7",
        ok: true,
        command: args[0] ?? "click",
        data: { executed: [command, ...args] },
      });
    } else {
      out = `ok:${command} ${args.join(" ")}`.trim();
    }

    return {
      exitCode,
      async stdout() {
        return out;
      },
      async stderr() {
        return err;
      },
    };
  }

  async snapshot(options?: { expiration?: string }): Promise<SandboxSnapshot> {
    this.assertActive();
    const id = this.nextSnapId();
    const createdAtMs = Date.now();
    this.snapshotStore.set(id, {
      id,
      files: new Map(this.files),
      createdAtMs,
      expiration: options?.expiration,
    });
    // Per @vercel/sandbox behavior, taking a snapshot stops the current microVM session.
    this._active = false;
    return { id, createdAtMs, expiration: options?.expiration };
  }

  async stop(): Promise<void> {
    this._active = false;
  }
}

export class InMemorySandboxFactory implements VercelSandboxFactory {
  private seq = 0;
  private snapSeq = 0;
  readonly snapshots = new Map<string, SnapshotImage>();
  readonly createdSandboxes: InMemoryMockSandbox[] = [];

  async create(options?: SandboxCreateOptions): Promise<InMemoryMockSandbox> {
    this.seq += 1;
    let seedFiles = new Map<string, string>();
    if (options?.source?.type === "snapshot") {
      const image = this.snapshots.get(options.source.snapshotId);
      if (!image) {
        throw new Error(`Unknown snapshotId: ${options.source.snapshotId}`);
      }
      seedFiles = new Map(image.files);
    }
    const name = options?.name ?? `skysandbox-vm-${this.seq}`;
    const vm = new InMemoryMockSandbox(name, seedFiles, this.snapshots, () => {
      this.snapSeq += 1;
      return `snap_${String(this.snapSeq).padStart(4, "0")}`;
    });
    this.createdSandboxes.push(vm);
    return vm;
  }
}
