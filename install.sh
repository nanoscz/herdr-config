#!/usr/bin/env bash
# Restores this configuration into Herdr: copies the repo files to ~/.config/herdr-app
# (or to $HERDR_APP_HOME). Backs up anything it overwrites first.
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$HOME_DIR/.backup-$STAMP"

if [ ! -d "$HOME_DIR" ]; then
  echo "$HOME_DIR does not exist. Open Herdr once so it creates its folder, then run this again." >&2
  exit 1
fi

FILES=(keys.json settings.json AGENTS.local.md one-dark-colors.md
       layouts/my-layout.json themes/one-dark-pro.json)
for f in "${FILES[@]}"; do
  if [ -e "$HOME_DIR/$f" ]; then mkdir -p "$BACKUP/$(dirname "$f")"; cp "$HOME_DIR/$f" "$BACKUP/$f"; fi
  mkdir -p "$HOME_DIR/$(dirname "$f")"; cp "$REPO/$f" "$HOME_DIR/$f"
done
for m in my-files my-changes my-sheet-tabs my-sheet-side; do
  if [ -d "$HOME_DIR/mods/$m" ]; then mkdir -p "$BACKUP/mods"; cp -R "$HOME_DIR/mods/$m" "$BACKUP/mods/$m"; fi
  mkdir -p "$HOME_DIR/mods/$m"; cp -R "$REPO/mods/$m/." "$HOME_DIR/mods/$m/"
done
# A mod can't import files from another mod: my-changes and the bars carry copies of my-files' shared files.
cp "$REPO/mods/my-files/editor.js" "$REPO/mods/my-files/highlight.js" "$REPO/mods/my-files/scrollbar.js" "$REPO/mods/my-files/i18n.js" "$REPO/mods/my-files/icons.js" "$REPO/mods/my-files/material-icons.js" "$REPO/mods/my-files/ui.js" "$HOME_DIR/mods/my-changes/"
for m in my-sheet-tabs my-sheet-side; do cp "$REPO/mods/my-files/i18n.js" "$HOME_DIR/mods/$m/"; done
[ -d "$BACKUP" ] && echo "Previous files backed up to: $BACKUP"
echo "Installed in $HOME_DIR"

if command -v herdr-app >/dev/null 2>&1; then
  for m in my-files my-changes my-sheet-tabs my-sheet-side; do herdr-app check "$HOME_DIR/mods/$m" 2>&1 | grep -v WARN || true; done
  if herdr-app status >/dev/null 2>&1; then
    herdr-app do layout.switch '{"name":"my-layout"}' >/dev/null 2>&1 || echo "Pick the 'my-layout' layout with ⇧⌘L."
    herdr-app do app.theme '{"name":"one-dark-pro"}' >/dev/null 2>&1 || echo "Pick the 'One Dark Pro' theme in Settings (⌘,)."
  else
    echo "Herdr is not running: once open, pick the 'my-layout' layout (⇧⌘L) and the 'One Dark Pro' theme (⌘,)."
  fi
fi
