# PI AF connection

The extension talks to PI AF through a small helper program, `PiAfBridge.exe`
(source in `bridge/`), which uses the PI AF SDK of the local PI AF Client and
your Windows account. It never asks for or stores credentials. PI Web API is
not used.

> **Status.** The TypeScript side is tested automatically on every change
> against a stand-in for the helper (`test/fixtures/fakeBridge.mjs`). The C#
> helper needs the PI AF SDK, so it cannot be built or tested in CI. It is
> verified by hand with the [Windows checklist](windows-checklist.md). Run
> that checklist against a **test** element template before you publish to a
> production PI System.

Requirements: Windows, a licensed PI AF Client (which provides the PI AF SDK)
and an account that can read the AF database. The AF SDK is not part of this
extension and is never redistributed.

Scope: PerformanceEquation (expression) **analysis templates**. Publishing
only updates existing analysis templates. The extension never creates or
deletes an AF object, and analyses of other kinds are skipped.

## Views

The **PI AF** icon in the activity bar opens two views.

| View | Shows |
| --- | --- |
| **Elements** | The connected database, its element hierarchy (loaded one level at a time) and an **Element Templates** node. Not connected: a **Connect** link. |
| **Attributes** | The attributes of the element or element template selected in **Elements**, with their child attributes, in alphabetical order (ignoring case) at every level. A template also lists the attributes it inherits from its base templates. |

Buttons in the **Elements** title bar: Reload Elements and Attributes,
Extract Analysis Templates, Publish Changed Files. Its `...` menu has Refresh
from Server, Extract All Analysis Templates from Server, Connect and
Disconnect.

### Group by Category or Template

The **Attributes** title bar has a **Group Attributes By...** button, the
counterpart of the *Group by: Category / Template* check boxes on the
Attributes tab of PI System Explorer. It opens a pick with two check boxes:

- **Category**: one `Category: <name>` folder per AF attribute category, with
  `Category: <None>` first for attributes that have none. An attribute with
  several categories appears in each of its folders.
- **Template**: one `Template: <name>` folder per element template that
  defines the attribute (for a derived template, the base template an
  inherited attribute comes from), with `Template: <None>` for attributes
  that do not come from a template.

With both checked, template folders sit inside the category folders. Folders
and the attributes inside them are sorted by name, ignoring case. Only top-level attributes are grouped: child attributes stay under
their parent, so a grouped view looks like this:

```text
▸ Category: <None>
▸ Category: Combustion
▾ Category: CombustionDashboard
  ▾ CombustionDashboard
    ▸ Daily
```

The view title shows the active grouping (`Furnace1 · grouped by Category`)
and each folder shows how many attributes it holds. The choice is stored in
the `piAnalysis.af.attributeGroupBy` setting, applies to every element and
template, and changing it regroups the listed attributes without reading the
server again. The attribute tooltip also lists its **Categories**.

Each attribute has two inline actions:

- **Relative** inserts `'Burner1|GasFlowError'`, a path below the analysis' own
  element.
- **Absolute** inserts
  `'\\AFSERVER\Plant\Site\Furnace1|Burner1|GasFlowError'`. An element
  template has no element, so its attributes offer **Relative** only.

The text goes to every cursor of the active `.piafexp` editor. Without one it
is copied to the clipboard.

Right-click an attribute and choose **Go to Analysis** to open the extracted
analysis that uses it. Analyses that write the attribute (an output mapping)
open at the assignment that computes the value; analyses that read it open at
the first reference. With more than one, a pick lists them, writers first
(`writes out1`, `reads it 2 times`). The search covers the `.piafexp` files of
the workspace in the folder of the connected database and of the element's
template (or the selected template) and the template that defines the
attribute; for an element, absolute references to that element's attribute
count too. References inside comments never count. When no extracted analysis
uses the attribute, extract the template's analyses first. An element's context menu has **Copy Element
Path**, and an element template with analyses has an inline **Extract Analysis
Templates** action.

## Commands

All are in the Command Palette under the category **PI AF**.

| Command | Id | What it does |
| --- | --- | --- |
| Connect | `piAnalysis.af.connect` | Starts the helper, connects to the PI System and selects the AF database. Asks for the PI System when the machine knows several, and for the database, unless the settings name them. |
| Disconnect | `piAnalysis.af.disconnect` | Ends the helper. Cached attributes stay available. |
| Reload Elements and Attributes | `piAnalysis.af.refreshExplorer` | Reads both views again, and the cached attributes used by completion, hover and warnings. |
| Group Attributes By... | `piAnalysis.af.groupAttributes` | Groups the **Attributes** view by category, element template, both or neither, like *Group by* in PI System Explorer. |
| Extract Analysis Templates... | `piAnalysis.af.extract` | Lists the element templates that have analysis templates, and writes the analyses of the selected ones as `.piafexp` files. |
| Extract All Analysis Templates from Server... | `piAnalysis.af.extractAll` | Writes the analyses of every element template in every database of the PI System. See [Extract a whole server](#extract-a-whole-server). |
| Refresh from Server | `piAnalysis.af.refresh` | Updates every extracted file from the server without losing local edits. |
| Compare with Server | `piAnalysis.af.compare` | Opens a diff of the server version (read-only, left) and the active file. Also in the editor context menu. |
| Publish Current File... | `piAnalysis.af.publishFile` | Publishes the active file. Also in the editor context menu. |
| Publish Changed Files... | `piAnalysis.af.publish` | Compares every extracted file with the server and publishes the ones you select. |

The view-only actions are `piAnalysis.af.insertRelative`,
`piAnalysis.af.insertAbsolute`, `piAnalysis.af.goToAnalysis`,
`piAnalysis.af.copyElementPath` and `piAnalysis.af.extractTemplate`. Everything the commands do is logged in the
**PI Analysis** output channel.

## AF settings

| Setting | Default | Description |
| --- | --- | --- |
| `piAnalysis.af.bridgePath` | empty | Full path of `PiAfBridge.exe`. Empty: `bridge\bin\PiAfBridge.exe` inside the extension folder. User (machine) setting only. |
| `piAnalysis.af.bridgeArgs` | `[]` | Extra arguments for the helper. Only needed when `bridgePath` is a launcher such as `node`. User (machine) setting only. |
| `piAnalysis.af.system` | empty | PI System (AF server) to connect to. Empty: the one known to this machine, or ask when there are several. |
| `piAnalysis.af.database` | empty | AF database. Empty: ask when connecting. |
| `piAnalysis.af.attributeWarnings` | `true` | Warn about attribute paths and mapping outputs the element template does not have. |
| `piAnalysis.af.attributeGroupBy` | `[]` | Group the **Attributes** view: `["category"]`, `["template"]`, both, or `[]` for a flat list. Set by **Group Attributes By...**. |

`bridgePath` and `bridgeArgs` choose a program to run, so a workspace cannot
set them: a value in `.vscode/settings.json` is ignored. In a workspace you
have not trusted (Restricted Mode), every PI AF command is disabled.

## Workflow

1. **Connect.** Nothing connects when VS Code starts. The helper starts on
   **Connect**, or when a command needs the server.
2. **Extract.** Each PerformanceEquation analysis template becomes
   `<Database>/<ElementTemplate>/<AnalysisTemplate>.piafexp` under the
   workspace folder. Characters that are not allowed in file names
   (`< > : " / \ | ? *`) become `_`. The header lines end in CRLF and the
   expression keeps the line breaks stored in AF. The GUID references AF keeps
   inside the stored text are removed, and variables without an output
   attribute get no mapping line. Analyses of other kinds are skipped and
   counted in the report.
3. **Edit.** Diagnostics, formatting and navigation work as for any
   `.piafexp` file. See [AF data in the editor](#af-data-in-the-editor).
4. **Refresh from Server.** For each extracted file:

   | Situation | Result |
   | --- | --- |
   | New analysis template on the server | The file is created. |
   | Only the server changed | The file is updated. |
   | Only the local file changed | The file is kept. Publish it when ready. |
   | Both changed | Conflict. The file is never overwritten. Use Compare with Server. |
   | The local file was deleted | The file is written again. |
   | The analysis template is gone from the server | Reported. The file is left alone. |

   Unsaved text in an editor counts as the local version. Versions are
   compared by what would be published (expression, variable mapping, output
   time, time rule, time rule configuration), so a difference in line endings
   alone is never a change.
5. **Compare with Server** shows exactly what a publish would change.

   ![The server version on the left and a local edit on the right](images/compare.png)

6. **Publish.** In order:
   - Unsaved edits are saved. What is published is what is on disk.
   - A file with error diagnostics is refused.
   - The server version is read first. If it is not the version your edits
     started from, the template is marked **CONFLICT** in the dialog, and
     **Publish Changed Files** does not preselect it.
   - A modal dialog names every analysis template and the fields that change,
     and warns that a change to an analysis template applies to every element
     derived from it. Choose **Publish**, **Dry Run** or cancel.
   - **Dry Run** checks the template out, writes the values, and undoes the
     check-out. Nothing is checked in.
   - After **Publish**, each template is read back and compared with what was
     sent. If the server holds something else, a dialog offers **Restore
     Server Version**, which writes back the exact values read before the
     publish.
   - If the helper stops or times out during a publish, each template is read
     back in the same way. It is reported as published, as failed when the
     server still has the previous version, or as not verified when the
     server cannot be read.
   - A folder extracted from one PI System is never published to another.

   ![The dialog that confirms a publish, with a dry run option](images/publish.png)

## Extract a whole server

**PI AF: Extract All Analysis Templates from Server...** covers every database
your account can read, not only the connected one. It uses the current
connection. Without one it asks for the PI System when there are several, and
never for a database. To use another PI System, disconnect first.

1. It counts the analysis templates in every database, then asks before it
   writes anything. The count includes analyses that are not expressions,
   which are skipped as usual.
2. It writes one folder per database, with the rules of **Refresh from
   Server**: a file with local edits or a conflict is never overwritten, so
   the command can be run again at any time.
3. A database, element template or file that fails is listed in the report,
   and the rest continues.

**Cancel** stops after the element template being read. The files written so
far are kept and recorded; run the command again to get the rest. Afterwards
**Refresh from Server** updates all extracted databases.

## AF data in the editor

While connected, the extension reads the attributes of the element template a
file belongs to: its own attributes, their child attributes, and those
inherited from base templates. It keeps them, so they are still there after a
disconnect and after VS Code restarts. They are read again on **Reload
Elements and Attributes** and on every new connection. A file is matched to
its element template through `.piaf/sync.json`, or through its
`<Database>/<ElementTemplate>/` folder when it was not extracted.

- **Completion.** Type `'` or `|`, or press Ctrl+Space inside single quotes,
  to pick an attribute path. Nothing is offered in a time argument such as
  `starttime` or `endtime`, for a PI time such as `'*-24h'`, or for a path
  that leaves the element (`\`, `..`, `%Element%`).
- **Hover.** An attribute reference or a mapping output shows the attribute's
  path, type, unit of measure, data reference, configuration and the element
  template that defines it, marked as inherited when that is a base template.
- **Warning.** `af-attribute-not-found` marks a single-quoted attribute path,
  and `af-output-attribute-not-found` a mapping output, that the element
  template does not have. PI times, values that may be either a time or an
  attribute, absolute paths, paths to other elements and commented-out text
  are never reported. A file with no cached attributes gets no warning.

The warning uses the attributes as they were last read. After adding an
attribute in PI System Explorer, run **Reload Elements and Attributes**. Turn
the warning off with `piAnalysis.af.attributeWarnings`.

## The sync manifest

Extract and Refresh record what they wrote in `.piaf/sync.json` in the
workspace folder:

```json
{
  "version": 1,
  "system": "AFSERVER",
  "files": {
    "Plant/FurnaceTemplate/DailyKPIs.piafexp": {
      "database": "Plant",
      "elementTemplate": "FurnaceTemplate",
      "analysisTemplate": "DailyKPIs",
      "id": "11111111-aaaa-bbbb-cccc-000000000001",
      "baseHash": "9f2c..."
    }
  }
}
```

- `system` is the PI System the folder belongs to. Use one folder per PI
  System.
- The names are the real AF names. File names are sanitised and cannot be
  turned back into them.
- `id` is the AF id of the analysis template.
- `baseHash` is a SHA-256 of the publishable fields as last seen on the
  server. Refresh and Publish compare it with the local file and the server
  to tell a local edit from a server change from a conflict.

Keep the manifest with the files, under version control if you use it.
Every key must be a relative `.piafexp` path inside the workspace folder; a
manifest with an absolute path, `..` or a backslash is refused.
Without it, a file is matched by its folder names only and every difference
from the server counts as a conflict. A manifest that is not valid is
reported, never silently replaced.

## The helper

`PiAfBridge.exe` is one long-lived process. It reads one JSON request per
line on stdin and writes one JSON response per line on stdout. stderr is log
text and appears in the **PI Analysis** output channel.

```text
{"id": 1, "method": "listDatabases", "params": {}}
{"id": 1, "result": [{"name": "Plant", "description": ""}]}
{"id": 2, "error": {"code": "notFound", "message": "..."}}
```

Methods: `hello`, `listSystems`, `connect`, `listDatabases`, `listElements`,
`listAttributes`, `listElementTemplates`, `getAnalysisTemplates`,
`publishAnalysisTemplates`. The schema is `src/af/protocol.ts`, and every
response is validated before it is used. The helper returns raw AF field
values. Formatting, GUID removal, comparison and sync decisions are all in
TypeScript under `src/af/`.

| File | Role |
| --- | --- |
| `Program.cs` | The request loop and method dispatch. |
| `Json.cs` | The wire format: parsing a request line, writing a result or error line. |
| `Params.cs` | Typed access to the `params` of a request. |
| `AfSession.cs` | The PI System connection. Refreshes a database before each request, so changes made on the server are seen. |
| `Browse.cs` | Databases, elements, element templates and attributes. |
| `AnalysisTemplates.cs` | Reading analysis templates, and writing them with check-out and check-in. |

JSON is handled by `JavaScriptSerializer` from .NET Framework, so the helper
has no dependency besides the AF SDK. `OSIsoft.AFSDK.dll` is referenced from
the local PI AF Client and is never copied or packaged.

To try the views without a PI System, point `piAnalysis.af.bridgePath` (in
your user settings) at `node` and set `piAnalysis.af.bridgeArgs` to the fake
bridge script and a JSON model file. `createModel` in `test/afHelpers.ts`
shows the model's shape.
