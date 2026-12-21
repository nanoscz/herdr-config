// Cmd+click on a path in a terminal (e.g. "src/app/foo.ts:25:23" in a compiler error) opens it in
// the Files panel at that line, like VS Code. The Files view picks the request up from
// shared("files.openRequest") and opens the file once the panel shows. Remote paths, binaries and
// paths outside the clicked terminal's folder go to the usual opener.
import { setShared, run, exec } from "herdr";

const BINARY = /\.(png|jpe?g|gif|webp|bmp|ico|icns|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|jar|dmg|pkg|exe|dll|so|dylib|o|a|class|woff2?|ttf|otf|eot|mp3|mp4|mov|avi|mkv|wav|flac|ogg|webm)$/i;

export async function handleLink({ link, source }) {
  const path = link?.path, cwd = source?.cwd;
  if (!path || !path.startsWith("/") || BINARY.test(path) || source?.machine) return "pass";
  if (cwd && !(path === cwd || path.startsWith(cwd.endsWith("/") ? cwd : cwd + "/"))) return "pass";
  const dir = (await exec("test", ["-d", path]).catch(() => ({ code: 1 }))).code === 0;
  setShared("files.openRequest", { path, dir, line: link.line ?? null, column: link.column ?? null, at: Date.now() });
  run("layout.show", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: "files" });
  return "handled";
}
