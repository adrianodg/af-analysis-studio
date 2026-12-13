# Architecture

AF Analysis Studio is a VS Code extension written in strict TypeScript. One
typed document model (tokens, a lossless syntax tree, a symbol table and a
dependency list) feeds every feature: diagnostics, formatting, hover,
completion, navigation, the workspace dependency index and the PI AF
connection.

## Layers

```text
src/
  extension.ts      activation: creates every service and provider
  language/         source text -> tokens -> syntax tree (lossless)
  semantics/        symbols, mappings, references, dependencies, validation
  formatter/        syntax tree -> formatted text
  metadata/         function documentation and function semantics
  services/         per-document analysis, cache, hover/completion/navigation logic
  workspace/        cross-file dependency index
  af/               PI AF connection: helper protocol, export format, sync, publish
  providers/        the only VS Code layer: translates the above into VS Code APIs
bridge/             C# helper that talks to the PI AF SDK (Windows)
```

Data flows one way:

```text
language -> semantics -> services -> providers
                 \-> formatter --/
metadata ---------^
workspace <- services
af <- language, semantics, services
```

### The VS Code boundary

Only `src/extension.ts` and `src/providers/**` may import `vscode`. ESLint
enforces this with `no-restricted-imports`. Everything else runs in plain
Node, which is why the core is tested with vitest and no VS Code runtime.

## `language/`

| File | Role |
| --- | --- |
| `source.ts` | Half-open `[start, end)` ranges in UTF-16 code units (the same unit as VS Code), and `LineMap` for offset ↔ line/column. Handles CRLF, LF and mixed endings. |
| `token.ts`, `tokenizer.ts` | One deterministic pass over the whole document. Metadata lines, `<br>`, `:=`, `..`/`...`, both quote kinds, all comment styles. Never throws on user input; unknown text becomes an `Unknown` token. |
| `ast.ts` | Node types: `AnalysisDocument`, the metadata sections, `AssignmentStatement`, expression nodes, trivia and `ErrorNode`. Every node keeps its range. |
| `parser.ts` | Recursive descent for the document and statements, precedence climbing for expressions. Recovers at `;`, metadata, `<br>` and line boundaries and keeps partial nodes. |
| `serializer.ts` | `printLossless` writes a parsed document back byte for byte. |
| `syntax.ts` | Keywords, metadata keys, invalid operators: the single list every other module uses. |
| `visitor.ts`, `traversal.ts` | Walking the tree. |
| `diagnostics.ts` | The diagnostic type shared by syntax and semantic checks. |

The language rules themselves are described in [file-format.md](file-format.md).

## `semantics/`

| File | Role |
| --- | --- |
| `symbols.ts` | Symbol table: assignments, variable references, function calls, attribute references, mappings, schedule metadata. Text inside comments is never a reference. |
| `mappings.ts` | Links each mapping entry to its assignment; finds duplicate and dangling mappings and outputs written twice. |
| `references.ts` | Classifies single-quoted values as attribute or time from the function argument they sit in. Statuses: `resolved`, `relative`, `ambiguous`, `unresolved`. |
| `dependencies.ts` | Data, control, output and temporal edges, with the access kind of the function (current value, time range, summary, previous event, recorded values…). |
| `deploymentModel.ts` | The document as the fields AF stores, for round trips. |
| `validation.ts` | Semantic diagnostics. |

## `metadata/`

- `function_reference/*.json` is documentation text for hover and completion.
  `schema.ts` validates each file and tolerates its noise; invalid files are
  skipped with a logged warning. The folder is optional: without it the
  extension still parses, formats and indexes, and stops reporting unknown
  functions.
- `functionMetadata.ts` is a typed table, keyed by case-insensitive function
  name, of what each function does: its argument roles (`attribute`, `time`,
  `value`, …) and its access kind. This table, not the JSON, drives semantics.
- `functionRegistry.ts` combines the two. The keyword pages (`IF.json`,
  `AND.json`, …) become keyword documentation, never functions.

## `formatter/`

`doc.ts` is a small document algebra (groups, line breaks, indentation).
`printer.ts` lays it out within `piAnalysis.formatter.maxLineLength`.
`formatter.ts` builds the document from the syntax tree.

Rules: the output is idempotent and means the same as the input. Quotes,
identifier casing, comments, metadata, mapping lines, `TimeRuleConfigString`,
semicolons and `<br>` markers are kept. Short expressions stay on one line;
long `IF` chains, `AND`/`OR` chains and argument lists wrap at their
structure. A document with severe parse errors is left alone.

## `services/`

`documentAnalysis.ts` computes, once per document version, the line map,
tokens, tree, diagnostics, symbols, mapping links and dependencies.
`documentAnalysisCache.ts` caches that result by URI and version, drops it on
close and debounces diagnostics so an older analysis never replaces a newer
one. Hover, completion and navigation logic live here as plain functions over
a `DocumentAnalysis`.

## `workspace/`

`workspaceIndex.ts` is the cross-file graph. Attribute identity includes the
database, element template and relative path (`context.ts` derives these from
the `<Database>/<ElementTemplate>/<Analysis>.piafexp` folder layout), so the
same relative path in two templates is never merged. Uncertain references stay
separate. The index answers who reads an attribute, which assignment writes
an output, upstream and downstream traces, and cycles. It updates
incrementally and drops entries for renamed or deleted files.

## `af/` and `bridge/`

See [af-connection.md](af-connection.md). The C# helper is deliberately thin:
it reads and writes AF objects and returns raw field values. Export format,
GUID removal, comparison and sync decisions are TypeScript in `src/af/`,
tested against `test/fixtures/fakeBridge.mjs`, a Node stand-in that speaks the
same protocol from an in-memory model.

## Where to add things

| To add | Change |
| --- | --- |
| A function's semantics (argument roles, access kind) | `src/metadata/functionMetadata.ts`, plus a test in `test/semantics.test.ts`. |
| A diagnostic | Syntax: `src/language/parser.ts`. Meaning: `src/semantics/validation.ts`. Use a kebab-case `code` and add a test. |
| A keyword or operator | `src/language/syntax.ts`, then the tokenizer, parser, formatter and the grammar in `syntaxes/pi-analysis.tmLanguage.json`. |
| An editor feature | Logic in `src/services/`, a thin provider in `src/providers/`, registration in `src/extension.ts`. |
| A PI AF helper method | `src/af/protocol.ts` (types and validators), `bridge/*.cs`, `test/fixtures/fakeBridge.mjs`, tests in `test/afConnection.test.ts`. |
