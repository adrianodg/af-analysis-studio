# Notes for AI coding assistants

Read [CONTRIBUTING.md](CONTRIBUTING.md) first; it is the source of truth for
setup, checks and conventions. Background:

- [docs/architecture.md](docs/architecture.md): layers, the VS Code import
  boundary, where to add a function, diagnostic or helper method.
- [docs/file-format.md](docs/file-format.md): the `.piafexp` format and the
  expression language rules (precedence, quotes, keywords, `IN`).
- [docs/af-connection.md](docs/af-connection.md): the PI AF helper protocol,
  extraction, sync and publish.

Rules that are easy to get wrong:

- Never convert single quotes to double quotes or the reverse. They mean
  different things.
- Never change identifier casing, comments, metadata lines, mapping lines,
  `TimeRuleConfigString` or `<br>` markers when formatting.
- `IF`, `THEN`, `ELSE`, `AND`, `OR`, `NOT`, `IN` are keywords in any casing,
  never functions.
- Keep `vscode` imports out of everything except `src/extension.ts` and
  `src/providers/**`.
- `printLossless` must reproduce any parsed file byte for byte, including
  mixed CRLF/LF line endings.
- Do not hand-edit `function_reference/*.json`. Function semantics belong in
  `src/metadata/functionMetadata.ts`.
- The C# helper in `bridge/` cannot be built without the PI AF SDK. Put logic
  in `src/af/` and test it against `test/fixtures/fakeBridge.mjs`.
- Use only the neutral example names (`CombustionDashboard`, `Burner1`,
  `FurnaceTemplate`, `Plant`, `AFSERVER`) in code, tests and docs. Never copy
  names from a real PI System.

Before finishing a change, run:

```sh
npm run typecheck && npm run lint && npm test && npm run build
```
