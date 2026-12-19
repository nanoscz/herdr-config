#!/usr/bin/env bash
# Updates this repo with the current Herdr configuration. Then: git add -A && git commit.
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
FILES=(keys.json settings.json AGENTS.local.md one-dark-colors.md
       layouts/my-layout.json themes/one-dark-pro.json)
if [ ! -d "$HOME_DIR/mods/my-files" ]; then echo "Configuration not found in $HOME_DIR" >&2; exit 1; fi
for f in "${FILES[@]}"; do
  if [ -e "$HOME_DIR/$f" ]; then mkdir -p "$REPO/$(dirname "$f")"; cp "$HOME_DIR/$f" "$REPO/$f"; fi
done
for m in my-files my-changes my-sheet-tabs my-sheet-side; do
  mkdir -p "$REPO/mods/$m"
  [ -d "$HOME_DIR/mods/$m" ] || continue
  for f in "$HOME_DIR/mods/$m/"*; do
    case "$(basename "$f")" in gpui-kit.d.ts) ;; *) cp -R "$f" "$REPO/mods/$m/" ;; esac
  done
done
for f in editor.js highlight.js scrollbar.js i18n.js icons.js material-icons.js ui.js; do
  cmp -s "$REPO/mods/my-files/$f" "$REPO/mods/my-changes/$f" || echo "Warning: $f differs between my-files and my-changes."
done
for m in my-sheet-tabs my-sheet-side; do
  cmp -s "$REPO/mods/my-files/i18n.js" "$REPO/mods/$m/i18n.js" || echo "Warning: i18n.js differs between my-files and $m."
done
cd "$REPO" && git status --short
