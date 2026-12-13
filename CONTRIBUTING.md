# Contributing to AF Analysis Studio

Thanks for helping. Bug reports, fixes, new function semantics, docs and
tests are all welcome.

AF Analysis Studio is an unofficial community project, not an AVEVA product.
Please don't contribute AVEVA documentation text, logos or SDK files.

## Ground rules

- **No real plant data.** Never put names from a real PI System (servers,
  databases, element or analysis templates, attributes, tags) in code, tests,
  fixtures, screenshots, issues or pull requests. Use the neutral examples
  that are already in the repository: `CombustionDashboard`, `Burner1`,
  `FurnaceTemplate`, `Plant`, `AFSERVER`. A test fails if a few known
  plant-style patterns appear in a tracked file.
- **Security problems** go through [SECURITY.md](SECURITY.md), not a public
  issue.
- Be kind. See the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node.js 20 or later (CI uses the current LTS) and VS Code 1.85 or
later. Any OS works for everything except the C# helper.

```sh
git clone https://github.com/adrianodg/af-analysis-studio.git
cd af-analysis-studio
npm ci
```

Open the folder in VS Code and press **F5** (*Run Extension*). The launch
configuration builds first and opens an Extension Development Host. Open a
folder with `.piafexp` files there, or use `test/fixtures/`.

More detail, including the Windows helper and packaging, is in
[docs/building-from-source.md](docs/building-from-source.md).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run typecheck` | Strict TypeScript, no emit. |
| `npm run lint` | ESLint with `typescript-eslint` strict rules and the `vscode` import boundary. |
| `npm test` | vitest, all of `test/**/*.test.ts`. No VS Code needed. |
| `npm run test:watch` | vitest in watch mode. |
| `npm run build` | esbuild bundle to `dist/extension.js`. |
| `npm run watch` | Rebuild on change. |
| `npm run package` | Universal `.vsix` (editor features; the PI AF helper only if it was built). |
| `npm run package:win` | `win32-x64` `.vsix` that includes the PI AF helper. Windows only. |
| `npm run build:bridge` | Build the C# helper. Windows with PI AF Client and the .NET SDK only. |

Before opening a pull request, run:

```sh
npm run typecheck && npm run lint && npm test && npm run build
```

CI runs the same on Ubuntu and Windows, plus `npm run package`.

## Code tour

Start with [docs/architecture.md](docs/architecture.md). In short:

```text
src/language   tokens and a lossless syntax tree
src/semantics  symbols, mappings, references, dependencies, diagnostics
src/formatter  AST-based formatter
src/metadata   function documentation and function semantics
src/services   per-document analysis and cache; hover, completion, navigation
src/workspace  cross-file dependency index
src/af         PI AF connection logic (no VS Code, no AF SDK)
src/providers  the only VS Code layer
bridge/        C# helper for the PI AF SDK
```

The file format and the language rules are in
[docs/file-format.md](docs/file-format.md); the PI AF side is in
[docs/af-connection.md](docs/af-connection.md).

## Conventions

- **Strict TypeScript.** No `any`; validate `unknown` at every boundary
  (JSON files, helper responses, settings).
- **`vscode` only in `src/extension.ts` and `src/providers/**`.** Put logic in
  a VS Code-free module and keep the provider thin. Lint enforces this.
- **Ranges are half-open UTF-16 offsets** `[start, end)`. Convert to
  lines and columns only in providers.
- **Never lose text.** The parser must round-trip any input byte for byte,
  including mixed CRLF/LF line endings. The formatter must be idempotent and
  must never change quotes, identifier casing, comments, metadata or `<br>`
  markers.
- **User syntax errors never throw.** Report a diagnostic and recover.
- **Function semantics** (argument roles, access kind) go in
  `src/metadata/functionMetadata.ts`. Don't edit `function_reference/*.json`.
- **The C# helper stays thin.** It reads and writes AF objects and returns raw
  values. Formatting, comparison and sync logic belong in `src/af/`, tested
  against `test/fixtures/fakeBridge.mjs`. If you change the protocol, update
  `src/af/protocol.ts`, `bridge/`, the fake bridge and the tests together.

## Tests

- Tests live in `test/`, fixtures in `test/fixtures/*.piafexp`.
- Every bug fix comes with a test that fails without it.
- Formatter changes need an idempotence check (format twice, same result) and
  a check that the parsed meaning is unchanged.
- The PI AF tests run against the fake bridge; nothing needs a PI System.
- Changes to the C# helper can't be tested in CI. Say in the pull request
  which steps of the [Windows checklist](docs/windows-checklist.md) you ran.

## Commits and pull requests

- One topic per pull request. Small is better.
- Commit messages: a short summary in the imperative ("Fix range of unclosed
  quotes"), a blank line, then what changed and why.
- Add a line under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything
  a user would notice.
- By contributing, you agree that your contribution is licensed under the
  [MIT License](LICENSE).
