# AGENTS.md

Instructions for AI coding agents (including OpenAI Codex) and contributors working on `skysandbox`.

## Architecture

- `src/types.ts`: Strict interfaces for `@vercel/sandbox` (`VercelSandboxLike`, `VercelSandboxFactory`), `vercel-labs/agent-desktop` v2.7 envelopes, and OpenAI Responses `computer_call`.
- `src/ref_map.ts`: Recursive `agent-desktop` v2.7 `data.tree` flattener, SHA-256 `stateDigest`, and strict ETag `@s<id>:eN` validator.
- `src/mock_sandbox.ts`: Deterministic in-memory `@vercel/sandbox` microVM emulator reproducing snapshot-stops-session + resume-from-snapshotId semantics.
- `src/checkpoint_orchestrator.ts`: `SkySandboxOrchestrator` managing microVM boot, pre-destructive checkpointing, SHA-256 checkpoint ledger verification, 1-call `rollback()`, origin allowlists, secret `--stdin` redaction, and blocked shell firewall.
- `src/cua_bridge.ts`: OpenAI Responses `computer_call` -> live `RefMap` pixel-to-`@ref` promoter & microVM command dispatcher.
- `src/cli.ts`: `demo` and `benchmark` commands.

## Commands

```bash
npm test
npm run demo
npm run benchmark
npx tsc --noEmit
```

## TypeScript Rules

1. **Zero runtime dependencies:** Only Node.js built-ins (`node:crypto`, `node:test`, `node:assert/strict`).
2. **Native Node `.ts` compatibility:** Keep `verbatimModuleSyntax: true` (`import type` for all types) and `erasableSyntaxOnly: true` (no TS `enum`, no constructor parameter properties). Always use explicit `.ts` extensions on relative imports.
3. **Never log secrets:** Any action with `secret: true` must use `--stdin` and `[REDACTED]` in `commandSummary`.
