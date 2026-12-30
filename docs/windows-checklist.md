# Windows checklist for the PI AF helper

Run this once on a Windows machine with PI AF Client, against a **test**
element template. Each step lists what to expect. If a step fails, the
**PI Analysis** output channel has the helper's messages.

**Prerequisites**

- [ ] Windows with PI AF Client (PI System Explorer) installed, and an account
      that can read the AF database and edit analysis templates on a test
      element template.
- [ ] `%PIHOME%\AF\PublicAssemblies\4.0\OSIsoft.AFSDK.dll` exists.
- [ ] .NET SDK 6 or later (`dotnet --version` prints a version). The helper
      targets .NET Framework 4.8: install the .NET Framework 4.8 Developer
      Pack if the build reports missing reference assemblies.
- [ ] Node.js 20 or later and VS Code 1.85 or later.
- [ ] A test element template with at least one expression analysis template
      that you may change, and one element derived from it.

**Build the helper**

- [ ] `npm ci`
- [ ] `npm run build:bridge` ends with `Build succeeded` and creates
      `bridge\bin\PiAfBridge.exe`. If the AF SDK is somewhere else:
      `dotnet build bridge/PiAfBridge.csproj -c Release -p:AfSdkPath="C:\path\OSIsoft.AFSDK.dll"`.
- [ ] `bridge\bin` does not contain `OSIsoft.AFSDK.dll`.
- [ ] In `cmd`: `echo {"id":1,"method":"hello"} | bridge\bin\PiAfBridge.exe`
      prints one line with `"protocolVersion":1` and the AF SDK version.
- [ ] `echo {"id":2,"method":"nope"} | bridge\bin\PiAfBridge.exe` prints an
      error with the code `unknownMethod`.

**Set the helper path**

- [ ] Run from source: `npm run build`, then F5 in VS Code. The helper in
      `bridge\bin` is found without a setting.
- [ ] Or set `piAnalysis.af.bridgePath` in your **User** settings to the full
      path of `PiAfBridge.exe`, which is needed whenever the helper is not
      inside the extension folder. The same setting in a workspace's
      `.vscode/settings.json` is ignored.
- [ ] Open a folder you have not trusted (Restricted Mode). The PI AF
      commands are disabled and the **Elements** view offers *Manage
      Workspace Trust*. Trust the folder to continue.
- [ ] Open an empty folder as the workspace for the extracted files.

**Connect**

- [ ] **PI AF: Connect** lists the PI Systems known to the machine when there
      are several, then the AF databases. No password prompt appears.
- [ ] The output channel shows `Connected to <system> / <database> as <your account>`.
- [ ] **Disconnect** then **Connect** works again.

**Browse**

- [ ] **Elements** shows the database, its root elements and **Element
      Templates**. Elements expand level by level and show their template.
- [ ] Selecting an element lists its attributes in **Attributes**, with type
      and unit. Child attributes expand.
- [ ] Selecting an element template lists its attributes, including the ones
      inherited from a base template. Their tooltip shows **Defined by**.
- [ ] Add an attribute to the test template in PI System Explorer and check it
      in. **Reload Elements and Attributes** shows it.
- [ ] **Group Attributes By...** with **Category** checked shows the same
      `Category: ...` folders, with the same attributes in each, as PI System
      Explorer with *Group by: Category* for the same element, including
      `Category: <None>` and an attribute that has two categories. The
      attribute tooltip lists its **Categories**.
- [ ] With **Template** checked as well, each category folder holds
      `Template: ...` folders that match *Group by: Category* plus
      *Template* in PI System Explorer. Clearing both returns the flat list.
- [ ] Attributes are listed alphabetically, ignoring case, at the top level,
      inside each folder and among child attributes.
- [ ] After extracting the element's template, **Go to Analysis** on a mapped
      output attribute opens the analysis at the assignment that writes it,
      and on an input attribute lists the analyses that read it.

**Insert paths**

- [ ] With a `.piafexp` editor active, **Relative** on an attribute inserts
      `'Parent|Child'` at the cursor.
- [ ] **Absolute** on an element's attribute inserts
      `'\\Server\Database\Element\Path|Attribute'`, and PI System Explorer
      accepts the same path in an expression.
- [ ] An element template's attributes offer **Relative** only.

**Extract**

- [ ] **PI AF: Extract Analysis Templates...** lists the element templates
      with their analysis counts. Select the test template.
- [ ] Files appear as `<Database>\<ElementTemplate>\<Analysis>.piafexp`, and
      `.piaf\sync.json` lists them.
- [ ] A file opens without diagnostics that PI System Explorer does not also
      report. It contains no GUIDs. Its header matches the variable mapping,
      output time and time rule shown in PI System Explorer.
- [ ] Analyses that are not expressions (event frame, rollup, SQC) are listed
      as skipped in the output channel.

- [ ] In an empty folder, **PI AF: Extract All Analysis Templates from
      Server...** asks for confirmation with a count, then creates a folder for
      each database that has expression analyses. Run it once while connected
      and once after **Disconnect**: it never asks for a database.
- [ ] Run it again and press **Cancel**. The message says it was cancelled, and
      running it once more reports the files as unchanged.

**AF data in the editor**

- [ ] In an extracted file, typing `'` inside an expression lists the
      template's attributes. Inside the `starttime` argument of `TagAvg` it
      does not.
- [ ] Hovering an attribute reference shows its type, unit and data reference.
- [ ] Changing a path to a name that does not exist shows the warning
      `af-attribute-not-found`. Undo the change.

**Refresh**

- [ ] **Refresh from Server** right after extracting reports every file as
      unchanged.
- [ ] Change the expression in PI System Explorer and check it in. Refresh
      reports the file as updated and the file shows the change.
- [ ] Edit the file locally and refresh. The file is reported as kept.
- [ ] Change the same analysis on the server too and refresh. The file is
      reported as a conflict and is not overwritten.

**Compare**

- [ ] **Compare with Server** on the edited file shows the server version on
      the left and only your edit as a difference. Line endings alone show no
      difference.

**Dry-run publish**

- [ ] Make a small edit to the test analysis, for example a number in the
      expression. **Publish Current File...** shows a dialog that names the
      template and the changed field.
- [ ] Choose **Dry Run**. The result says validated, nothing written.
- [ ] In PI System Explorer, after a refresh, the analysis template is
      unchanged and is not checked out.
- [ ] A file with a syntax error is refused before any dialog.

**Publish on the test template**

- [ ] **Publish Current File...**, then **Publish**. The result says published
      and verified.
- [ ] PI System Explorer, after a refresh, shows the new expression, the same
      variable mapping and the same schedule. The analysis of the derived
      element shows the change and still runs.
- [ ] **Compare with Server** now reports no difference, and Refresh reports
      the file as unchanged.
- [ ] Edit an output mapping line and the time rule configuration, publish,
      and check both in PI System Explorer.

**Verify and restore**

- [ ] Publishing a file whose server version changed in the meantime marks it
      **CONFLICT** in the dialog.
- [ ] If a publish ever reports "NOT verified", choose **Restore
      Server Version** and confirm in PI System Explorer that the template is
      back to its earlier values.
- [ ] To undo the test publish, restore the earlier expression in the file (or
      from version control) and publish again.

**Package**

- [ ] `npm run package:win` creates `af-analysis-studio-win32-x64-<version>.vsix`.
      `npx vsce ls --no-dependencies` lists `bridge/bin/PiAfBridge.exe` and no
      `OSIsoft.AFSDK.dll`.
- [ ] Install that VSIX in a clean VS Code (*Extensions: Install from
      VSIX...*) and **Connect** works without setting `bridgePath`.

When every box is ticked, the helper can be considered verified for this
PI System. Note the PI AF Client version from the `hello` line with the
result.
