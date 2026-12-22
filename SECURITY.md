# Security Policy

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories (`https://github.com/ginio15/skysandbox/security/advisories/new`) or email `giorgos.iniotakis@gmail.com`.

## Security Invariants

- Secret text inputs (`secret: true`) are routed via `--stdin` and redacted from `ExecutionReceipt.commandSummary`.
- High-risk shell patterns (`rm -rf /`, `mkfs`, `curl | sh`, etc.) are blocked prior to microVM execution.
- Pre-destructive checkpoint records are linked via a SHA-256 hash chain verifiable with `verifyCheckpointLedger()`.
