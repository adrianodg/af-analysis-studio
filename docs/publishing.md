# Publishing (maintainers)

How to release AF Analysis Studio to the VS Code Marketplace and Open VSX,
and how the public repository was created.

## Before the first public release

- [ ] **Permission.** If the extension was built as part of a job, check
      the employment contract or ask the employer before publishing it under
      your own name.
- [ ] **Clean tree.** The test suite passes. Its *confidential data* test in
      `test/regressions.test.ts` scans every tracked file for naming patterns
      from real plant data; add a pattern there if you know of another one.
- [ ] **Screenshots** in `README.md` use only the `CombustionDashboard`
      example, never a real PI System.
- [ ] **Windows.** The [Windows checklist](windows-checklist.md) passed with
      the helper that goes into the `win32-x64` package.

## Create the public repository (once)

The private development repository stays as the archive. The public one
starts from a single commit of the clean tree, so no earlier history, local
paths or personal e-mail addresses are published.

```sh
# In the private repository, on the branch to publish:
git status                         # must be clean
mkdir ../af-analysis-studio
git archive open-source-prep | tar -x -C ../af-analysis-studio

cd ../af-analysis-studio
git init -b main
git config user.name  "Adriano Goulart"
git config user.email "44497896+adrianodg@users.noreply.github.com"

# Stage first: the confidential-data test scans the files git tracks.
git add -A
npm ci && npm run typecheck && npm run lint && npm test && npm run build && npm run package
rm -f *.vsix
git status --short                 # only the archived files, nothing from dist/ or node_modules/

git commit -m "AF Analysis Studio 0.3.0"

# The commit contains .github/workflows/, and GitHub rejects pushing it
# without the token's `workflow` scope (gh logs in without it).
gh auth refresh -h github.com -s workflow
gh repo create adrianodg/af-analysis-studio --public --source=. --remote=origin --push \
  --description "Unofficial VS Code extension for PI AF analysis expressions (.piafexp)"
```

If `gh repo create` made the repository but the push failed, fix the cause
and run `git push -u origin main`. Don't run `gh repo create` again: the
repository and the `origin` remote already exist.

`git archive` exports tracked files only, so ignored local folders never
leave the machine. `.gitignore` keeps them out of the new repository too.

Then, on GitHub:

```sh
R=adrianodg/af-analysis-studio
gh api -X PUT repos/$R/private-vulnerability-reporting      # Security → Report a vulnerability
gh api -X PUT repos/$R/vulnerability-alerts                 # Dependabot alerts
gh api -X PUT repos/$R/automated-security-fixes             # Dependabot security updates
gh repo edit $R --add-topic vscode-extension --add-topic pi-af --add-topic asset-analytics
```

Protect `main` under **Settings → Branches** (or **Rules**): require a pull
request and the `ubuntu-latest` and `windows-latest` CI checks before
merging, and block force pushes.

## Marketplace publisher (once)

1. Sign in at <https://marketplace.visualstudio.com/manage> with a Microsoft
   account and create the publisher **`adrianodg`** (it must match
   `publisher` in `package.json`).
2. In Azure DevOps (<https://dev.azure.com>), create a Personal Access Token:
   *Organization: All accessible organizations*, scope *Marketplace →
   Manage*. Keep the expiry short and store it in a password manager.
3. `npx vsce login adrianodg` and paste the token.

## Open VSX (once)

Open VSX serves VSCodium, Cursor and other VS Code-compatible editors.

1. Sign in at <https://open-vsx.org> with GitHub, link an Eclipse account and
   sign the publisher agreement.
2. Create an access token in the Open VSX settings.
3. `npx ovsx create-namespace adrianodg -p <token>`

## Release routine

1. Move the `[Unreleased]` entries in `CHANGELOG.md` under a new version
   heading with today's date, and update the compare links at the bottom.
2. Bump the version without tagging yet:

   ```sh
   npm version minor --no-git-tag-version   # or patch / major
   ```

3. Run the full check and commit:

   ```sh
   npm ci && npm run typecheck && npm run lint && npm test && npm run build && npm run package
   git commit -am "Release 0.4.0"
   git tag v0.4.0 && git push origin main v0.4.0
   ```

4. Build both packages:
   - Universal: download the `vsix` artifact from the CI run of the tag (or
     run `npm run package` where `bridge/bin` is empty).
   - Windows: on Windows, `npm run build:bridge`, run the
     [Windows checklist](windows-checklist.md) if the helper changed, then
     `npm run package:win`.
   - Consider signing `PiAfBridge.exe` (Authenticode) before packaging;
     unsigned executables can be blocked by SmartScreen or antivirus tools.
5. Publish:

   ```sh
   npx vsce publish --packagePath af-analysis-studio-0.4.0.vsix af-analysis-studio-win32-x64-0.4.0.vsix
   npx ovsx publish af-analysis-studio-0.4.0.vsix -p <token>
   npx ovsx publish af-analysis-studio-win32-x64-0.4.0.vsix -p <token>
   ```

6. Create the GitHub release with both files:

   ```sh
   gh release create v0.4.0 *.vsix --title "0.4.0" --notes "See CHANGELOG.md"
   ```

Versions follow semantic versioning. A release that changes the `.piafexp`
output of Extract or the formatter in a way users will see in diffs is at
least a minor version.

## Removing the function reference

`function_reference/*.json` holds AVEVA documentation text (see `NOTICE`).
If it has to go:

1. Delete the folder. Nothing else is required for the extension to work:
   hover and completion lose the function help text, and unknown-function
   warnings are switched off. `npm run package` still works (the `files`
   pattern may match nothing).
2. About ten tests check help text or the registry built from the folder.
   Replace them with tests against a small, self-written fixture.
3. Release a patch version and say so in `CHANGELOG.md`.
