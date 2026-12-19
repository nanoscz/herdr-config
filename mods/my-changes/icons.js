// Material Icon Theme (VS Code) icons for files and folders, as the extension picks them:
// exact file name, then the longest dotted extension ("component.ts" before "ts"); folders by name.
import { ICONS } from "./material-icons.js";

const DIR = "mods/my-files/icons";

export function fileIcon(name) {
  const lower = name.toLowerCase();
  let icon = ICONS.fileNames[lower];
  if (!icon) {
    const parts = lower.split(".");
    for (let k = 1; k < parts.length && !icon; k++) icon = ICONS.fileExtensions[parts.slice(k).join(".")];
  }
  return `${DIR}/${icon ?? ICONS.file}.svg`;
}

export function folderIcon(name, open) {
  const lower = name.toLowerCase(), base = ICONS.folderNames[lower];
  const icon = open ? (ICONS.folderOpenNames[lower] ?? (base ? `${base}-open` : ICONS.folderOpen)) : (base ?? ICONS.folder);
  return `${DIR}/${icon}.svg`;
}
