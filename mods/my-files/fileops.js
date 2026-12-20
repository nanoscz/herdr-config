// File operations behind the Files panel's context menu: create, rename, copy, move and delete.
// They run through `sh` so they work the same on a remote machine (`on`). Paths are absolute.
import { exec, window } from "herdr";
import { tr } from "./i18n.js";

const EXISTS = 3, INTO_ITSELF = 4;
const base = path => path.replace(/\/+$/, "").split("/").pop();

async function sh(script, args, on) {
  const r = await exec("sh", ["-c", script, "fileops", ...args], { on });
  if (r.code === EXISTS) throw new Error(tr("alreadyExists", { name: base(args[args.length - 1]) }));
  if (r.code === INTO_ITSELF) throw new Error(tr("pasteIntoItself"));
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `exit ${r.code}`);
  return r.stdout;
}

/** An empty file; folders in its name ("a/b.ts") are made too, like VS Code. */
export const createFile = (abs, on) => sh('[ -e "$1" ] && exit 3; mkdir -p "$(dirname "$1")" && : > "$1"', [abs], on);

export const createFolder = (abs, on) => sh('[ -e "$1" ] && exit 3; mkdir -p "$1"', [abs], on);

export const rename = (from, to, on) => sh('[ -e "$2" ] && exit 3; mkdir -p "$(dirname "$2")" && mv "$1" "$2"', [from, to], on);

/**
 * Copies (or moves) `src` into the folder `dir`. A name already taken there becomes
 * "name copy.ext", "name copy 2.ext"… as in VS Code. Returns the new absolute path.
 */
export async function paste(src, dir, move, on) {
  const out = await sh(`src=$1; dir=$2; name=\${src##*/}; stem=$name; ext=
case "$dir/" in "$src/"*) exit 4;; esac
case "$name" in ?*.*) stem=\${name%.*}; ext=.\${name##*.};; esac
dest="$dir/$name"
if [ "$3" = move ] && [ "$dest" = "$src" ]; then printf %s "$dest"; exit 0; fi
n=1
while [ -e "$dest" ] || [ -L "$dest" ]; do
  if [ $n = 1 ]; then dest="$dir/$stem copy$ext"; else dest="$dir/$stem copy $n$ext"; fi
  n=$((n+1))
done
if [ "$3" = move ]; then mv "$src" "$dest"; else cp -R "$src" "$dest"; fi && printf %s "$dest"`, [src, dir, move ? "move" : "copy"], on);
  return out;
}

/** This computer on macOS: to the Trash (recoverable). Anywhere else: deleted for good. */
export const toTrash = on => !on && window()?.platform === "macos";
export const remove = (abs, on) => toTrash(on)
  ? sh('if [ -x /usr/bin/trash ]; then /usr/bin/trash "$1"; else osascript -e "on run argv" -e "tell application \\"Finder\\" to delete (POSIX file (item 1 of argv) as alias)" -e "end run" "$1" >/dev/null; fi', [abs], on)
  : sh('rm -rf -- "$1"', [abs], on);
