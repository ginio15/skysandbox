# Changelog

All notable changes to `skysandbox` will be documented in this file.

## [0.1.0] - 2026-12-22

### Added
- `SkySandboxOrchestrator` wrapping `@vercel/sandbox` microVMs with automatic pre-destructive snapshot checkpointing, transparent resume-from-snapshot, SHA-256 hash-chained checkpoint ledger, and 1-call `rollback()`.
- `buildRefMap` and `validateScopedRef` implementing `vercel-labs/agent-desktop` contract v2.7 recursive tree flattening, ETag `@s<id>:eN` prefix enforcement, and `{ delivery, retry }` error envelopes.
- `executeOpenAIComputerCall` bridge promoting OpenAI Responses `computer_call` pixel clicks onto live `@ref` controls with `--stdin` secret redaction.
- `InMemoryMockSandbox` / `InMemorySandboxFactory` for deterministic zero-network CI testing.
- CLI (`demo`, `benchmark`) and 24-scenario microVM safety benchmark (`100%` accuracy).
