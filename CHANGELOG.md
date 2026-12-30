# Changelog

All notable changes to AF Analysis Studio are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **PI AF: Extract All Analysis Templates from Server...** writes the
  analyses of every element template in every database of a PI System. It
  shows the count before it starts, can be cancelled, and keeps local edits.

### Changed

- New extension icon: the letters AF as a folded ribbon, crossed by a trend
  line. The **PI AF** icon in the activity bar matches it.

### Fixed

- Publish no longer reports a failure without checking when the PI AF helper
  stops or times out. The server is read back, so a template that was written
  is reported as published, and one that differs can be restored.
- `LinRegr(y, starttime, endtime [, pctgood])` no longer gets a warning about
  too few arguments, and its times are no longer taken for attributes.
- Function help: removed text the documentation import left in 130 function
  reference files: notes repeated two or three times, stray words at the end
  of sentences, argument names split in two, and "Please log in to submit
  feedback." shown as an example description. Fixed examples whose code and
  description had swapped places or that did not parse (`Minute`, `Second`,
  `Month`, `Cot`, `Weekday`, `Rate`, `Atn2`, `DeltaValue`), and wrong values
  (`Csc(1.1)` returns 1.1221; `FirstValue`, not `FirstVal`; `ELSE` applies
  when the condition is False).

## [0.3.0] - 2026-12-04

First public release, as **AF Analysis Studio**.

### Added

- Parser for the whole `.piafexp` export: variable mappings, output time,
  time rule and its configuration, `<br>` markers, `:=` assignments and all
  comment styles, with lossless round trips including mixed line endings.
- Diagnostics with recovery: syntax errors, operators from other languages,
  unknown functions, bare `Exit`/`NoOutput`, variables used before their
  definition, duplicate or dangling output mappings.
- AST-based formatter that keeps quotes, casing, comments, metadata and
  `<br>` markers. Format Document and Format Selection.
- Hover documentation, completion, outline, go to definition, find
  references across analyses.
- Workspace dependency index: upstream and downstream tracing through mapped
  outputs, and cycle detection.
- PI AF connection on Windows through the PI AF SDK: browse elements,
  element templates and attributes; insert relative or absolute attribute
  paths; extract analysis templates; refresh from the server; compare and
  publish analysis templates back, with dry run, verification and restore.
- Attribute completion, hover and missing-attribute warnings from the
  attributes cached at the last connection.

### Security

- `piAnalysis.af.bridgePath` and `piAnalysis.af.bridgeArgs` are machine
  settings that a workspace cannot set; PI AF commands are disabled in
  untrusted workspaces.
- The sync manifest (`.piaf/sync.json`) cannot point outside the workspace
  folder.

[Unreleased]: https://github.com/adrianodg/af-analysis-studio/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/adrianodg/af-analysis-studio/releases/tag/v0.3.0
