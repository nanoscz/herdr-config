# Herdr configuration

My configuration for [Herdr](https://herdr.dev) (the desktop app), kept here so I can restore it in
seconds after a reinstall or on a new machine.

It turns the **Files** and **Changes** panels into something close to VS Code: an editor with
**One Dark Pro** highlighting, **Material Icon Theme** icons, an editable inline diff and per-hunk
staging, all available in English or Spanish.

- [What's included](#whats-included)
- [Install / restore](#install--restore)
- [Saving new changes](#saving-new-changes)
- [Repo layout](#repo-layout)
- [Maintenance](#maintenance)
- [Troubleshooting](#troubleshooting)

## What's included

### Files panel (`mods/my-files`)

- Custom editor with One Dark Pro Darker colors; **⌘S** saves (local files under 400 KB only).
- Highlighting for JS/TS, CSS/SCSS, HTML, JSON, Markdown, YAML, TOML, shell, Dockerfile, Python, Go, Rust,
  Java/Kotlin, C/C++, C#, PHP, Ruby, Swift, Lua, SQL and more; anything else opens as plain text.
- Search by file name in the header (*Quick Open* style), with results as a list or a tree.
- Git status in the tree, like VS Code: names colored by state (**A** new/untracked, **M** modified,
  **D** deleted, **U** conflict, with a tooltip), a dot on folders that hold changes, and git-ignored
  files and folders dimmed. Search results are colored too.
- Browser-like history: ← / →, mouse back/forward buttons, and a 🏠 button to return to the project root.
- Breadcrumbs for the open file, *Collapse* / *Expand folders* buttons, and a **VS Code ↗** button.
- Right-click menu on the tree: New File / New Folder, Cut / Copy / Paste, Copy Path / Copy Relative Path,
  Rename and Delete (to the Trash on this Mac). After a click on the tree, the shortcuts work too
  (⌘X ⌘C ⌘V, ⌥⌘C, ⌥⇧⌘C, ↩ to rename, ⌘⌫ to delete).

### Changes panel (`mods/my-changes`)

- Files open editable with the diff inline (added lines in green, removed in red), compared against
  the git index like VS Code; **⌘S** saves.
- *Staged Changes* and *Changes* groups, with **+ / −** buttons per file and per group.
- Per hunk: **↺ Revert** and **+ Stage** (stages only that hunk).
- **↺ Discard All Changes** on the *Changes* group, and **↺** per file (both ask first): tracked files go back to their staged or
  committed version, untracked files go to the Trash. Staged changes and conflicted files are left alone.
- List or tree view (with compacted folders); ← / → move between files.
- During a cherry-pick, merge or revert, the commit box is pre-filled with git's message (`MERGE_MSG`).
- With nothing to commit, the **Commit** button becomes **Sync Changes N↑ M↓** (pull, then push) or
  **Publish Branch** (`push -u`) when the branch has no upstream, like VS Code. Counts are as of the last
  fetch; git never prompts for a password here (it fails with its message instead).

### Merge conflicts (Files and Changes, `mods/my-files/merge.js`)

- Each `<<<<<<<` / `=======` / `>>>>>>>` block is colored (current green, incoming blue) with
  **Accept Current Change | Accept Incoming Change | Accept Both Changes** above it
  (undoable with ⌘Z; save with ⌘S).
- **Resolve in Merge Editor** (bottom right) opens VS Code's merge editor: *Incoming*
  and *Current* side by side, the *Result* under them. Per conflict: *Accept Incoming / Current*,
  *Accept Combination* and *Ignore*; ✓ in a pane's header accepts all of that side, ↺ resets everything.
  A conflict with nothing accepted shows its common ancestor (*No Changes Accepted*).
- **Complete Merge** saves the file and stages it (`git add`); with conflicts left, it asks first.
  The Result is read-only: hand edits go in the normal editor afterwards.
- In Changes, conflicted files open without the diff (only the conflicts).

### Everything else

| What | Where |
|---|---|
| Tab bar (clone of `sheet-tabs`), translated | `mods/my-sheet-tabs/` |
| Sidebar: spaces, agents, machines (clone of `sheet-side`), translated | `mods/my-sheet-side/` |
| Stock layout with `my-files` and `my-changes` in the right panel | `layouts/my-layout.json` |
| **One Dark Pro** theme (background `#23272e`) | `themes/one-dark-pro.json` |
| Key bindings, including ⌘S in Files and Changes | `keys.json` |
| App settings (font size 13, layout language…) | `settings.json` |

**Highlight color:** `colors.accent` in `themes/one-dark-pro.json` (`#528bff`) colors the dividers on hover/drag
(sidebar and Changes) and the focused pane's border. The terminal cursor can't reference it, so `cursor`
in the same file holds the same hex: change both together.

## Install / restore

**Requirements:** Herdr installed and opened at least once (it creates `~/.config/herdr-app`). Optional: the
`herdr-app` command on your `PATH`, so the script can check the mods and activate the layout and theme.

If you don't have the repo yet, clone it first:

```bash
git clone https://github.com/nanoscz/herdr-config.git ~/apps/herdr-config
```

Then run the installer:

```bash
cd ~/apps/herdr-config
./install.sh
```

`install.sh`:

1. Backs up anything it will overwrite to `~/.config/herdr-app/.backup-<date>`.
2. Copies settings, layout, theme and mods to `~/.config/herdr-app`.
3. Syncs the files shared between mods (see [Maintenance](#maintenance)).
4. If Herdr is running, checks the mods and activates the `my-layout` layout and the `One Dark Pro` theme.

If they weren't activated automatically: pick the layout with **⇧⌘L** → `my-layout`, and the theme in
**Settings (⌘,)** → `One Dark Pro`.

To install into another folder: `HERDR_APP_HOME=/other/path ./install.sh`.

### Language

**Settings (⌘,) › Look**, on the `my-layout` layout card, **Language** option (`en` / `es`).
It applies to Files, Changes, the tab bar and the sidebar. Strings live in `mods/my-files/i18n.js`:
any new visible text must be added there in both languages.

## Saving new changes

After changing the configuration from Herdr (or editing the mods in `~/.config/herdr-app`):

`backup.sh` copies `~/.config/herdr-app` → repo and warns if the copies differ.

```bash
cd ~/apps/herdr-config
./backup.sh
git add -A && git commit -m "Update Herdr configuration"
```

## Repo layout

```
.
├── install.sh                  repo → ~/.config/herdr-app
├── backup.sh                   ~/.config/herdr-app → repo
├── keys.json · settings.json   key bindings and app settings
├── layouts/my-layout.json
├── themes/one-dark-pro.json
├── mods/
│   ├── my-files/               Files panel (source of the shared files)
│   │   └── icons/              Material Icon Theme SVGs (generated)
│   ├── my-changes/             Changes panel
│   ├── my-sheet-tabs/          tab bar
│   └── my-sheet-side/          sidebar
├── tools/build-material-icons.mjs
└── docs/one-dark-colors.md     reference color palette
```

## Maintenance

### Files shared between mods

A Herdr mod can't import files from another mod, so some files are **copied**. The source is always
in `mods/my-files/`:

| File | Copied to |
|---|---|
| `editor.js`, `highlight.js`, `scrollbar.js`, `icons.js`, `material-icons.js`, `ui.js`, `merge.js` | `my-changes/` |
| `i18n.js` | `my-changes/`, `my-sheet-tabs/`, `my-sheet-side/` |

Edit the one in `my-files/`: `install.sh` always copies it to the others, and `backup.sh` warns if they differ.

### Icons (Material Icon Theme)

File and folder icons come from the VS Code extension **Material Icon Theme**
(MIT license, in `mods/my-files/icons/LICENSE.txt`). To regenerate them from the installed extension
(the first command updates `mods/my-files/icons` and `material-icons.js` in `~/.config/herdr-app`):

```bash
node tools/build-material-icons.mjs
cp ~/.config/herdr-app/mods/my-files/{icons.js,material-icons.js} ~/.config/herdr-app/mods/my-changes/
./backup.sh
```

Optional arguments: `node tools/build-material-icons.mjs [extension-path] [herdr-app home]`.

### Checking a mod

```bash
herdr-app check ~/.config/herdr-app/mods/my-files
```

### Herdr updates

The mods are clones of the stock `files`, `changes`, `sheet-tabs` and `sheet-side` mods (version 0.1.21, see
`cloned_from` in each `mod.json`). If a new Herdr release changes them significantly, the clones may need
to be redone (`herdr-app do mod.clone`) and the changes reapplied.

`gpui-kit.d.ts`, `herdr.d.ts` and `AGENTS.md` are not stored: Herdr generates them.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `install.sh` says `~/.config/herdr-app` doesn't exist | Open Herdr once and run it again. |
| The panels are still the stock ones | Pick the `my-layout` layout with ⇧⌘L. |
| A panel is empty or shows an error | `herdr-app check ~/.config/herdr-app/mods/<mod>` shows the problem. |
| `backup.sh` warns that two files differ | A copy was edited instead of the source in `my-files/`: move the change to the source and copy again. |
| ⌘S doesn't save | The file is remote, larger than 400 KB, or changed on disk since it was opened. |
| I want to undo an install | Copy the contents of `~/.config/herdr-app/.backup-<date>` back into `~/.config/herdr-app`. |
