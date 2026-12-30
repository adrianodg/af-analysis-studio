# AF Analysis Studio

> **Unofficial.** AF Analysis Studio is an independent, community-built
> extension. It is not affiliated with, endorsed by or supported by AVEVA.
> For help with PI AF itself, contact AVEVA.

Edit PI AF analysis expressions (Performance Equation analyses) in VS Code
as `.piafexp` files: diagnostics while you type, a formatter that never
changes what an expression means, navigation and dependency tracing across
analyses. On Windows with PI AF Client, connect to PI AF to browse elements
and attributes, extract analysis templates, and publish your edits back.

It is for engineers who maintain PI AF analyses and want version control,
diffs and a real editor for them.

![Warnings in the Problems panel and hover help on an output mapping](docs/images/editor.png)

## Features

**Editor (any OS)**

- Reads the whole PI Builder-compatible export: variable mappings, output
  time, time rule and its configuration, `<br>` markers, `:=` assignments,
  semicolons and all three comment styles. See the
  [file format](docs/file-format.md).
- Diagnostics with error recovery: syntax errors, operators from other
  languages (`==`, `&&`, `!`…) with the PI replacement, unknown functions,
  bare `Exit`/`NoOutput`, variables used before they are defined, duplicate
  or dangling output mappings.
- A formatter that keeps quotes, identifier casing, comments, metadata and
  `<br>` markers, and wraps long `IF` chains, `AND`/`OR` chains and argument
  lists. **Format Document** and **Format Selection**; the result is stable
  when you format twice.
- Hover help for functions, variables, mappings, attribute references and
  PI time values. Completion for functions and earlier variables.
- Outline, Go to Definition and Find All References, across analyses.
- Dependency tracing through mapped outputs: **Show Upstream
  Dependencies**, **Show Downstream Dependencies** and **Show Circular
  Dependencies**.

  ![Downstream dependencies of an output, across three analyses](docs/images/dependencies.png)

**PI AF connection (Windows)**

![The PI AF view with the Elements and Attributes of an example furnace](docs/images/af-explorer.png)

- Browse elements, element templates and attributes, grouped by category or
  template like PI System Explorer.
- Insert a relative or absolute attribute path at the cursor.
- Extract analysis templates as `.piafexp` files, for selected element
  templates or for every database of a server, refresh them from the server
  without losing local edits, compare with the server, and publish
  changes back, with a dry run, a read-back check and a restore option.
- Attribute completion, hover details and warnings for attribute paths the
  element template does not have.

Publishing only **updates existing PerformanceEquation analysis
templates**. The extension never creates or deletes AF objects. A template
change applies to every element derived from it; the confirmation dialog
says so. Try it on a test template first.

Details: [PI AF connection](docs/af-connection.md).

## Quick start

1. Install **AF Analysis Studio** from the Extensions view.
2. Open a folder with `.piafexp` files, or create `Example.piafexp`:

   ```piafexp
   // AnalysisRuleVariableMapping:
   // out1||CombustionDashboard|Daily|Burner1GasFlowError;
   // AnalysisOutputTime:
   // TimeRule: Periodic
   // TimeRuleConfigString: Offset=0;Frequency=3600
   ST := '*-1h';
   out1 := TagAvg('Burner1|GasFlowError', ST, '*');
   ```

3. Hover `TagAvg`, run **Format Document**, or right-click `out1` and choose
   **Find All References**.
4. For PI AF: open the **PI AF** view in the activity bar and choose
   **Connect**.

Keep extracted analyses in a folder layout of
`<Database>/<ElementTemplate>/<AnalysisTemplate>.piafexp`; relative
attribute paths are matched per element template.

## Requirements

| Feature | Needs |
| --- | --- |
| Editor features | VS Code 1.85 or later, any OS. |
| PI AF connection | Windows x64, a licensed **PI AF Client** (it provides the PI AF SDK) and a Windows account with access to the AF database. Install the Windows (`win32-x64`) package of the extension, which includes the helper program. |

The PI AF SDK is not included and is never redistributed. The extension uses
the one installed with your PI AF Client.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `piAnalysis.formatter.maxLineLength` | `100` | Width before the formatter wraps. |
| `piAnalysis.formatter.indentSize` | `4` | Continuation indent. |
| `piAnalysis.formatter.normalizeHtmlBreaks` | `false` | Collapse `<br><br>` into `<br>`. Off because the markers are part of the export. |
| `piAnalysis.diagnostics.debounceMs` | `250` | Delay before re-analysing after an edit. |
| `piAnalysis.af.system` | empty | PI System (AF server). Empty: the machine's default, or ask. |
| `piAnalysis.af.database` | empty | AF database. Empty: ask when connecting. |
| `piAnalysis.af.attributeWarnings` | `true` | Warn about attribute paths and mapping outputs the element template does not have. |
| `piAnalysis.af.attributeGroupBy` | `[]` | Group the Attributes view by `category`, `template`, both, or neither. |
| `piAnalysis.af.bridgePath` | empty | Path of the PI AF helper. Empty: the one bundled with the extension. User settings only. |
| `piAnalysis.af.bridgeArgs` | `[]` | Extra helper arguments. User settings only. |

## Privacy and security

- No telemetry. The extension sends nothing anywhere.
- No credentials are asked for or stored. The PI AF connection uses your
  Windows account.
- The only external process is the PI AF helper, started when you connect.
- In an untrusted workspace (Restricted Mode) the PI AF commands are
  disabled, and a workspace can never choose which helper program runs.

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Function help text

Function help comes from the files in `function_reference/`, which contain
text from the AVEVA PI Server documentation. That text is © AVEVA and is not
covered by this project's MIT License (see [NOTICE](NOTICE)). The extension
works without it: if the folder is removed, everything except function help
keeps working.

## Documentation

- [File format and language rules](docs/file-format.md)
- [PI AF connection](docs/af-connection.md) and the
  [Windows checklist](docs/windows-checklist.md)
- [Building from source](docs/building-from-source.md)
- [Architecture](docs/architecture.md)
- [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

## License and trademarks

[MIT](LICENSE), except `function_reference/` (see [NOTICE](NOTICE)).

AVEVA, PI System, PI Server, PI AF, PI AF SDK, PI System Explorer, PI Builder
and Asset Analytics are trademarks of AVEVA Group Limited or its affiliates.
They are used only to describe what this extension works with. This project
is not affiliated with or endorsed by AVEVA.
