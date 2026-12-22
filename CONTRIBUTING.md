# Contributing to SkySandbox

Contributions are welcome! Run tests and strict typechecking before opening a PR:

```bash
npm test
npm run benchmark
npx tsc --noEmit
```

Keep zero runtime dependencies and preserve native Node.js `.ts` execution (`verbatimModuleSyntax` + `erasableSyntaxOnly`).
