# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Report it privately through GitHub: on the repository page, open
**Security → Report a vulnerability** (GitHub Security Advisories). Include
what you found, how to reproduce it, and the versions of the extension and
VS Code. You should get an answer within a week. Once a fix is released the
advisory is published, with credit to you unless you prefer otherwise.

Never include real PI System names, server names, credentials or plant data
in a report. Replace them with neutral names such as `AFSERVER`, `Plant` and
`Burner1`.

## Supported versions

Only the latest released version receives security fixes.

## Threat model

AF Analysis Studio edits local `.piafexp` files and, optionally, talks to a
PI AF server through a local helper program.

| Area | Design |
| --- | --- |
| Network | The extension makes no network connections itself. The only external process is the PI AF helper, started on **Connect**; the helper talks to PI AF through the PI AF SDK. |
| Telemetry | None. Nothing is collected or sent anywhere. |
| Credentials | Never asked for and never stored. The helper uses the Windows account running VS Code (integrated security). |
| Helper process | Started with `spawn` and an argument list, never through a shell. It speaks JSON lines on stdin/stdout; every response is validated before use (`src/af/protocol.ts`). |
| Helper location | `piAnalysis.af.bridgePath` and `piAnalysis.af.bridgeArgs` are machine settings: only your user settings can set them, never a workspace's `.vscode/settings.json`. The extension also reads only the user value. |
| Workspace Trust | In Restricted Mode every PI AF command is disabled and the helper is never started. Editing, diagnostics, formatting and navigation still work. |
| Files written | Extract and Refresh write only `.piafexp` files and `.piaf/sync.json` inside the chosen workspace folder. Paths from `.piaf/sync.json` that are absolute, contain `..` or a backslash, or are not `.piafexp` files are refused, and every write is checked to stay inside the folder. File names from AF are sanitised, including Windows reserved names such as `CON` and `NUL`. |
| Writes to PI AF | Only existing PerformanceEquation analysis templates are updated, after a modal confirmation that names each template. The extension never creates or deletes an AF object. Each publish is read back and verified, with an offer to restore the previous server values. |
| Rendered content | Hover, completion and tree tooltips render Markdown with command links and HTML disabled (`isTrusted = false`, `supportHtml = false`). |
| Dependencies | The packaged extension has no runtime npm dependencies. Development dependencies are kept current by Dependabot and checked with `npm audit`. |

Out of scope: the security of PI AF, the PI AF SDK and the Windows account
used to connect. Permissions on AF objects are enforced by PI AF, not by
this extension.
