// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image, uniform_list } from "gpui-kit";
import { CodeEditor } from "./editor.js";
import { highlight, JS_EXTS, ONE_DARK, declaredFunctions, importedNames, supported, langOf } from "./highlight.js";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, ScrollHandle, InputState, Input, TextView } from "gpui-base";
import { AutoBars } from "./scrollbar.js";
import { fileIcon, folderIcon } from "./icons.js";
import { iconButton, conflictBanner, isSaveConflict, confirmDialog } from "./ui.js";
import * as ops from "./fileops.js";
import { MergeEditor, inlineConflicts, hasConflictMarkers, resolveButton } from "./merge.js";

// Tree row height: VS Code's explorer (22px) + 20%.
const ROW = 26;
import { tr, lang } from "./i18n.js";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, props, nextCommand, notify, run, shared, setShared, appHome } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
// Where `name` is declared in `text`: { line, col } (0-based) or null. Functions, classes, types,
// variables; with `members`, also class methods, accessors and properties (a call statement like
// "  save();" is not a declaration, except in a .d.ts-like line "save(): void;").
const MODS = "(?:@[\\w$.]+(?:\\([^)]*\\))?\\s+)*(?:(?:export|default|declare|public|private|protected|static|readonly|async|override|abstract|get|set|accessor)\\s+)*";
function findDecl(text, name, members, inType = null) {
  if (!text || !name) return null;
  const esc = name.replace(/\$/g, "\\$");
  const top = new RegExp(`^\\s*${MODS}(?:class|interface|type|enum|function\\*?|const|let|var|namespace)\\s+${esc}\\b`);
  const method = new RegExp(`^\\s*${MODS}\\*?\\s*${esc}\\s*(?:<[^>]*>)?\\s*\\(`);
  const prop = new RegExp(`^\\s*${MODS}${esc}\\s*[?!]?\\s*(?::|=(?!=))`);
  const lines = text.split("\n");
  let fallback = null, first = 0;
  // A member of a known type: search from its class / interface on (another class may share the name).
  if (inType) { const re = new RegExp(`\\b(?:class|interface)\\s+${inType.replace(/\$/g, "\\$")}\\b`); const k = lines.findIndex(l => re.test(l)); if (k >= 0) first = k; }
  for (let i = first; i < lines.length; i++) {
    const l = lines[i];
    if (top.test(l)) return { line: i, col: Math.max(0, l.search(new RegExp(`\\b${esc}\\b`))) };
    if (!members || fallback) continue;
    if ((method.test(l) && (!/\)\s*;\s*$/.test(l) || /\)\s*:\s*[^;]+;\s*$/.test(l))) || prop.test(l)) fallback = { line: i, col: Math.max(0, l.search(new RegExp(`\\b${esc}\\b`))) };
  }
  return fallback;
}
// The type of a field, parameter or variable `name` in `text`: "x: Type", "x = inject(Type)" or "x = new Type(".
function typeOf(text, name) {
  const esc = name.replace(/\$/g, "\\$");
  const m = new RegExp(`\\b${esc}\\s*[?!]?\\s*:\\s*(?:readonly\\s+)?([A-Za-z_$][\\w$]*)`).exec(text)
    ?? new RegExp(`\\b${esc}\\s*=\\s*inject\\s*(?:<[^>]*>)?\\(\\s*([A-Za-z_$][\\w$]*)`).exec(text)
    ?? new RegExp(`\\b${esc}\\s*=\\s*new\\s+([A-Za-z_$][\\w$]*)`).exec(text);
  return m ? m[1] : null;
}
// A relative path without "." and ".." steps ("src/app/../x/./y" → "src/x/y"); a leading ".." stays.
const norm = path => {
  const out = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop(); else out.push(part);
  }
  return out.join("/");
};
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
// Atom One Dark–style mapping from the active theme's colors.
// Exact token colors for themes whose background matches (VS Code palettes).
const PALETTES = {
  // One Dark Pro Darker (VS Code, zhuangtongfa.material-theme) → themes/one-dark.json
  "#23272e": {
    keyword: "#c678dd", string: "#98c379", "string.escape": "#56b6c2", comment: "#7f848e",
    function: "#61afef", type: "#e5c07b", number: "#d19a66", boolean: "#d19a66",
    constant: "#e5c07b", variable: "#e5c07b", property: "#e06c75", member: "#e06c75", operator: "#abb2bf",
    punctuation: "#abb2bf", tag: "#e06c75", attribute: "#d19a66",
    heading: "#e06c75", strong: "#d19a66", emphasis: "#c678dd", code: "#98c379",
    quote: "#7f848e", list: "#e06c75", link: "#61afef",
  },
};
function syntaxColors(t) {
  const exact = PALETTES[String(t.background).toLowerCase()];
  if (exact) return exact;
  return { keyword: t.ansi5, string: t.ansi2, "string.escape": t.ansi6, comment: t.dim, function: t.ansi4,
    type: t.ansi3, number: t.ansi3, boolean: t.ansi3, constant: t.ansi3, variable: t.ansi1, property: t.ansi1,
    operator: t.ansi6, punctuation: t.foreground, tag: t.ansi1, attribute: t.ansi3,
    heading: t.ansi1, strong: t.ansi3, emphasis: t.ansi5, code: t.ansi2, quote: t.dim, list: t.ansi1, link: t.ansi4 };
}
// Git decoration colors for the tree's names (like VS Code's explorer): One Dark Pro's exact values
// (docs/one-dark-colors.md), else the theme's. Letters as in Changes: A new/untracked, M, D, U conflict.
function gitColors(t) {
  if (String(t.background).toLowerCase() === "#23272e") return { A: "#83f57d", M: "#e0b873", D: "#ff616e", U: "#ff616e", ignored: "#555b66" };
  return { A: t.ansi2, M: t.working ?? t.ansi3, D: t.ansi1, U: t.blocked ?? t.ansi1, ignored: t.dim };
}
const GIT_TIP = { A: "gitAdded", M: "gitModified", D: "gitDeleted", U: "gitConflict" };
// A folder takes its most urgent file's state.
const STRENGTH = { A: 1, M: 2, D: 3, U: 4 };
function gitMark(xy) {
  if (xy.includes("U") || xy === "AA" || xy === "DD") return "U";
  return xy === "??" || xy.includes("A") ? "A" : xy.includes("D") ? "D" : "M";
}
const themeKey = () => { const t = theme(); return [t.background, t.foreground, t.ansi1, t.ansi4, t.ansi5].join(); };
// The project's files: git's list (tracked + untracked, not ignored), or every file but .git / node_modules.
async function listFiles(root, on) {
  const git = await exec("git", ["-c", "core.quotepath=off", "ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, on, timeout: 15000 }).catch(() => null);
  if (git?.code === 0) return git.stdout.split("\0").filter(Boolean);
  const find = await exec("find", [".", "-type", "f", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*"], { cwd: root, on, timeout: 15000 }).catch(() => null);
  return (find?.stdout ?? "").split("\n").filter(Boolean).map(p => p.replace(/^\.\//, ""));
}
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || tr("cannotListFolder"));
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || tr("cannotListFolder"));
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.dirMarks = {}; this.ignored = new Set();
    this.refresh(cx);
    cx.spawn(async cx => { for (;;) { const c = await nextCommand(); if (c === "save") await this.save(cx); if (c === "search") this.focusSearch(cx); cx.notify(); } });
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    // The open file follows the disk while it has no unsaved edits (e.g. Changes discarded it).
    cx.timer.every(1500, cx => this.syncOpenFile(cx));
    // Unsaved edits, for the dot on the tab bar's Files button (my-sheet-tabs). Written only when it changes.
    cx.timer.every(250, () => { const d = Boolean(this.dirty); if (Boolean(shared("files.dirty")) !== d) setShared("files.dirty", d); });
    // A path Cmd+clicked in a terminal (link.js): opened here, at its line.
    this.openReqAt = 0;
    cx.timer.every(100, cx => this.takeOpenRequest(cx));
    // The file list's own rounded scrollbar: show it while it scrolls, then fade it.
    this.treeScroll = ScrollHandle.new(); this.treeBars = new AutoBars(); this.treeCount = 0;
    cx.timer.every(50, cx => { if (!this.file && this.treeBars.tick(this.treeScroll.offset().y)) cx.notify(); });
    // File search (like VS Code's quick open, inside the panel).
    this.query = ""; this.hits = []; this.hit = 0; this.hitScroll = ScrollHandle.new();
    // The tree's context menu (right click) and its keyboard shortcuts, like VS Code's explorer.
    this.treeFocus = cx.focus_handle(); this.menu = null; this.clip = null; this.naming = null; this.deleting = null; this.sel = null;
    this.makeSearch("");
    cx.timer.every(500, cx => { if (this.searchLang !== lang() && !this.searching) { this.makeSearch(this.query); cx.notify(); } });
  }

  // ---------- file search
  makeSearch(value) {
    this.search?.release();
    this.searchLang = lang();
    this.search = InputState.new({ placeholder: tr("searchFiles"), value });
    this.search.on("change", (_e, cx) => { this.setQuery(this.search.value(), cx); });
    this.search.on("submit", (_e, cx) => this.openHit(this.hit, cx));
    this.search.on("focus", (_e, cx) => { this.searching = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.searching = false; cx.notify(); });
  }

  setQuery(q, cx) {
    const was = this.query;
    this.query = q;
    if (!q.trim()) { this.hits = []; cx.notify(); return; }
    // The file list is read when a search starts (and again if the folder changed).
    if (!was.trim() || this.allRoot !== this.root) this.loadAll(cx);
    this.match(); cx.notify();
  }

  loadAll(cx) {
    const root = this.root, on = this.on;
    if (!root) return;
    this.allRoot = root; this.allLoading = true;
    cx.spawn(async cx => {
      const list = await listFiles(root, on);
      if (this.allRoot !== root) return;
      this.all = list.slice(0, 200000); this.allLoading = false;
      this.match(); cx.notify();
    });
  }

  // Ranks paths like a quick open: the name containing the query beats the folder containing it,
  // which beats the letters merely appearing in order. Space-separated words must all match.
  match() {
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean), out = [];
    if (!words.length || !this.all) { this.hits = []; return; }
    const inOrder = (text, w) => { let i = 0; for (const ch of text) if (ch === w[i]) i++; return i === w.length; };
    for (const path of this.all) {
      const lower = path.toLowerCase(), name = lower.slice(lower.lastIndexOf("/") + 1);
      let score = 0, ok = true;
      for (const w of words) {
        const n = name.indexOf(w), p = lower.indexOf(w);
        if (n === 0) score += 1000; else if (n > 0) score += 700 - Math.min(n, 100);
        else if (p >= 0) score += 300 - Math.min(p, 100) / 2;
        else if (inOrder(name, w)) score += 150; // letters in order count in the name only: across a whole path they match nearly anything
        else { ok = false; break; }
      }
      if (ok) out.push([score - path.length / 100, path]);
    }
    out.sort((a, b) => b[0] - a[0]);
    this.hits = out.slice(0, 2000).map(x => x[1]);
    this.hit = 0;
  }

  // link.js's request: a file (at a line) or a folder under the open folder. Kept a few seconds,
  // until this view knows its folder (the panel may only just have started).
  takeOpenRequest(cx) {
    const req = shared("files.openRequest");
    if (!req || req.at <= this.openReqAt) return;
    if (Date.now() - req.at > 8000) { this.openReqAt = req.at; return; }
    const root = this.root;
    if (!root || this.on) return;
    const prefix = root.endsWith("/") ? root : root + "/";
    if (!req.path.startsWith(prefix)) return; // waiting for the folder to follow the clicked terminal
    this.openReqAt = req.at;
    const rel = req.path.slice(prefix.length);
    if (req.dir) { this.revealFolder(rel, cx); cx.notify(); return; }
    this.lineRequest = req.line ? { path: rel, line: req.line, column: req.column } : null;
    if (this.file === rel) { if (this.lineRequest) { this.lineRequest = null; this.revealLine(req, cx); } }
    else { this.focusOpened = rel; this.go(rel, cx); }
    cx.notify();
  }

  // ---------- Cmd+click: go to definition, like VS Code (imports, methods and properties)
  // - a quoted path of an import line, or a name an import brings in: the file it comes from (at the
  //   name's declaration);
  // - this.foo / foo(): where foo is declared in this file;
  // - this.service.save(), service.save(), Class.save(): save in the file of service's type (from the
  //   constructor, a field, inject(Type) or new Type) or of the imported Class.
  // While Cmd is held the editor underlines what linkAt finds under the pointer. Only text is read:
  // no compiler, so a name declared twice resolves to the first one.
  importLinkAt(p) {
    const ed = this.ed;
    if (!ed) return null;
    const line = ed.lines[p.line] ?? "", col = p.col;
    if (/\b(import|from|require|export|@import|@use|@forward|templateUrl|styleUrls?|loadChildren|loadComponent)\b/.test(line))
      for (const m of line.matchAll(/(['"`])([^'"`\n]+?)\1/g))
        if (col >= m.index && col < m.index + m[0].length) return { a: m.index + 1, b: m.index + 1 + m[2].length, kind: "import", spec: m[2], name: null };
    let a = col, b = col;
    while (a > 0 && /[\w$]/.test(line[a - 1])) a--;
    while (b < line.length && /[\w$]/.test(line[b])) b++;
    const word = line.slice(a, b);
    if (!word || !/^[A-Za-z_$]/.test(word)) return null;
    const { map, text } = this.importedNames();
    // A member: what comes before the dot says where to look.
    // A chain broken over lines ("this.http\n  .get(…)"): the receiver ends the line above.
    let head = line.slice(0, a);
    if (/^\s*\??\.\s*$/.test(head) && p.line > 0) head = ed.lines[p.line - 1].trimEnd() + ".";
    const before = /(?:([\w$]+)\s*[?!]?\s*\.\s*)?([\w$]+|\))\s*[?!]?\s*\.\s*$/.exec(head);
    if (before) {
      const recv = before[2], outer = before[1];
      if (recv === ")" || recv === "super") return null;
      if (recv === "this") {
        const at = findDecl(text, word, true);
        return at && at.line !== p.line ? { a, b, kind: "local", ...at } : null;
      }
      if (outer && outer !== "this") return null; // a.b.c: b's type isn't known
      const imported = map.get(recv);
      if (imported && /^[A-Z]/.test(recv)) return { a, b, kind: "member", spec: imported.spec, member: word, type: imported.name };
      const type = typeOf(text, recv);
      if (!type) return null;
      const typeImport = map.get(type);
      if (typeImport) return { a, b, kind: "member", spec: typeImport.spec, member: word, type: typeImport.name };
      const at = findDecl(text, word, true); // a class of this same file
      return at && at.line !== p.line ? { a, b, kind: "local", ...at } : null;
    }
    const hit = map.get(word);
    if (hit) return { a, b, kind: "import", spec: hit.spec, name: hit.name };
    const at = findDecl(text, word, false);
    return at && at.line !== p.line ? { a, b, kind: "local", ...at } : null;
  }

  // Every name the open file imports → { spec, name in the module }, and the text, kept until it changes.
  importedNames() {
    const ed = this.ed;
    if (this.importsCache?.ed === ed && this.importsCache.version === ed.version) return this.importsCache;
    const map = new Map(), text = ed.lines.join("\n");
    for (const m of text.matchAll(/import\s+(?:type\s+)?([\s\S]*?)\s+from\s*(['"])([^'"]+)\2/g)) {
      if (m[1].length > 2000) continue;
      for (const part of m[1].replace(/[{}]/g, ",").split(",")) {
        const t = part.trim().replace(/^type\s+/, "");
        if (!t) continue;
        const alias = /^(?:\*\s+as\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(t);
        if (!alias) continue;
        const local = alias[2] ?? alias[1], orig = t.startsWith("*") ? null : alias[1];
        if (!map.has(local)) map.set(local, { spec: m[3], name: orig });
      }
    }
    return this.importsCache = { ed, version: ed.version, map, text };
  }

  followImport(p, cx) {
    const from = this.file, hit = this.importLinkAt(p), root = this.root;
    if (!from || !hit || this.on) return;
    const open = (path, at) => setShared("files.openRequest", { path: under(root, path), dir: false, line: at?.line ?? null, column: at?.column ?? null, at: Date.now() });
    // Opened by the 100 ms timer (takeOpenRequest), like a terminal link: a load started from a click doesn't run.
    if (hit.kind === "local") { open(from, { line: hit.line + 1, column: hit.col + 1 }); return; }
    cx.spawn(async cx => {
      const target = await this.resolveImport(hit.spec, from).catch(() => null);
      if (this.file !== from || this.root !== root) return;
      if (!target) { notify({ title: tr("importNotFound"), body: hit.spec }); return; }
      const name = hit.kind === "member" ? hit.member : hit.name;
      let at = null;
      if (name) {
        const text = await readTextFile(under(root, target), { on: this.on }).catch(() => null);
        const d = findDecl(text ?? "", name, hit.kind === "member", hit.type ?? null);
        if (d) at = { line: d.line + 1, column: d.col + 1 };
      }
      open(target, at);
      cx.notify();
    });
  }

  // The project's TypeScript path aliases (compilerOptions.baseUrl / paths in tsconfig.json).
  async tsPaths() {
    if (this.tsCache?.root === this.root) return this.tsCache;
    const out = { root: this.root, base: "", paths: {}, baseUrl: false };
    const text = await readTextFile(under(this.root, "tsconfig.json"), { on: this.on }).catch(() => null);
    try {
      const json = JSON.parse((text ?? "{}").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));
      const o = json.compilerOptions ?? {};
      out.base = norm(o.baseUrl ?? "."); out.baseUrl = Boolean(o.baseUrl); out.paths = o.paths ?? {};
    } catch {}
    return this.tsCache = out;
  }

  // The project file an import names (relative to the root), or null.
  async resolveImport(spec, from) {
    const root = this.root, on = this.on, dir = from.split("/").slice(0, -1).join("/");
    const join = (a, b) => norm(a ? `${a}/${b}` : b);
    const bases = [];
    if (spec.startsWith(".")) bases.push(join(dir, spec));
    else if (!spec.startsWith("/") && !/^[a-z]+:/i.test(spec)) {
      const ts = await this.tsPaths();
      for (const [pat, targets] of Object.entries(ts.paths)) {
        const star = pat.endsWith("*"), pre = star ? pat.slice(0, -1) : pat;
        if (star ? spec.startsWith(pre) : spec === pat)
          for (const t of targets) bases.push(join(ts.base, star ? t.replace("*", spec.slice(pre.length)) : t));
      }
      if (ts.baseUrl) bases.push(join(ts.base, spec));
      bases.push(join(dir, spec), norm(spec)); // styles and templates: next to the file, or from the root
      const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0], sub = spec.slice(pkg.length);
      if (!sub) {
        const json = await readTextFile(under(root, `node_modules/${pkg}/package.json`), { on }).catch(() => null);
        try { const p = JSON.parse(json ?? ""); for (const k of ["types", "typings", "module", "main"]) if (typeof p[k] === "string") bases.push(join(`node_modules/${pkg}`, p[k])); } catch {}
      }
      bases.push(`node_modules/${pkg}${sub}`);
    }
    const EXTS = [".ts", ".tsx", ".d.ts", ".js", ".mjs", ".jsx", ".json", ".scss", ".sass", ".css", ".less", ".html"];
    const tries = [];
    for (const b of bases.filter(b => b && !b.startsWith(".."))) {
      const name = b.split("/").pop(), parent = b.slice(0, -name.length);
      tries.push(b, ...EXTS.map(e => b + e), `${parent}_${name}.scss`, `${parent}_${name}`, ...EXTS.map(e => `${b}/index${e}`));
    }
    if (!tries.length) return null;
    const r = await exec("sh", ["-c", 'for f do [ -f "$f" ] && { printf %s "$f"; exit 0; }; done; exit 1', "sh", ...new Set(tries)], { cwd: root, on });
    return r.code === 0 && r.stdout ? r.stdout : null;
  }

  // Puts the cursor on a 1-based line (and column) and scrolls it into view, a few lines from the top.
  async revealLine({ line, column }, cx) {
    const ed = this.ed;
    if (!ed || this.mode !== "view") return;
    for (let i = 0; i < 20 && !(ed.viewH && ed.lh); i++) await cx.sleep(30);
    if (this.ed !== ed) return;
    const l = Math.max(0, Math.min(ed.lines.length - 1, line - 1));
    ed.anchor = null; ed.goal = null;
    ed.cursor = { line: l, col: Math.max(0, Math.min(ed.lines[l].length, (column ?? 1) - 1)) };
    const view = ed.layout(), count = view ? view.rows.length : ed.lines.length;
    ed.scrollToRow(Math.max(0, ed.viewIndex(l) - 5), count);
    ed.focus.focus(); cx.notify();
  }

  // The my-files.search command: shows the Files tree and puts the keyboard in the search.
  focusSearch(cx) {
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel-body", child: "files" });
    if (this.file) this.go(null, cx);
    this.search.focus(); cx.notify();
  }
  // With a file open the header shows its path as a breadcrumb (like VS Code): a folder opens the
  // tree there, the file name stays put.
  breadcrumb(t) {
    const parts = this.file.split("/"), name = parts.pop();
    const sep = () => svg("mods/my-files/chevron-right.svg").size(11).flex_none().text_color(t.dim);
    // Fit by estimate (proportional text ≈ 7px a character at 12.5px): keep the folders nearest the file,
    // fold the leading ones into "…" (which opens the deepest of them), like VS Code.
    const room = (this.crumbW ?? 400) - 4, folderW = p => p.length * 7 + 6 + 13, nameW = name.length * 7 + 27 + (this.dirty ? 13 : 0);
    let used = nameW, first = parts.length;
    while (first > 0 && used + folderW(parts[first - 1]) + (first > 1 ? 30 : 0) <= room) { used += folderW(parts[first - 1]); first--; }
    const crumb = (label, path, tip) => div().id(`crumb-${path}`).flex_none().px(3).rounded(4).cursor_pointer().text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_click((_e, cx) => this.revealFolder(path, cx)).child(label);
    const out = [];
    if (first > 0) out.push(div().id("crumb-more").flex_none().px(3).rounded(4).cursor_pointer().text_color(this.crumbMenu ? t.foreground : t.muted)
      .when(Boolean(this.crumbMenu), d => d.bg(t.hover)).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tr("fullPath"))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.crumbMenu = !this.crumbMenu; cx.notify(); }).child("…"), sep());
    for (let k = first; k < parts.length; k++) { const path = parts.slice(0, k + 1).join("/"); out.push(crumb(parts[k], path, path), sep()); }
    out.push(h_flex().flex_1().min_w(0).gap(5).items_center().px(3)
      .child(image(fileIcon(parts.length ? this.file.split("/").pop() : this.file)).size(14).flex_none())
      .child(div().min_w(0).truncate().text_color(t.foreground).child(name))
      // Unsaved: a small white dot after the name.
      .when(Boolean(this.dirty), el => el.child(div().flex_none().size(7).rounded_full().bg(t.foreground).tooltip(tr("unsaved"))))
      .child(div().flex_1()));
    return h_flex().id("files-crumbs").flex_1().min_w(0).gap(2).items_center().overflow_hidden().text_size(12.5)
      .on_size_change((size, cx) => { const w = size.width / settings().zoom; if (Math.abs(w - (this.crumbW ?? 0)) > 1) { this.crumbW = w; cx.notify(); } })
      .children(out);
  }

  // The "…" breadcrumb's list: the whole path, one folder per line (indented), then the file.
  crumbMenuView(t, top) {
    const parts = this.file.split("/"), name = parts.pop();
    const rows = parts.map((part, k) => {
      const path = parts.slice(0, k + 1).join("/");
      return h_flex().id(`crumb-menu-${path}`).h(ROW).flex_none().pl(8 + k * 12).pr(10).gap(6).items_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.crumbMenu = false; this.revealFolder(path, cx); })
        .child(image(folderIcon(part, false)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(part));
    });
    rows.push(h_flex().h(ROW).flex_none().pl(8 + parts.length * 12).pr(10).gap(6).items_center().text_color(t.muted)
      .child(image(fileIcon(name)).size(16).flex_none()).child(div().flex_1().min_w(0).truncate().child(name)));
    return div().absolute().inset_0().id("crumb-menu-backdrop")
      .on_mouse_down("left", (_e, cx) => { this.crumbMenu = false; cx.notify(); })
      .child(v_flex().id("crumb-menu").absolute().top(top).left(12).min_w(220).max_w(420).max_h(400).overflow_y_scroll().p(5)
        .rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg().text_size(12.5)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .children(rows));
  }

  // A breadcrumb folder: back to the tree with that folder (and its parents) open and in view.
  revealFolder(path, cx) {
    if (this.file) this.go(null, cx);
    if (this.query) this.clearSearch(cx);
    const parts = path.split("/");
    for (let k = 1; k <= parts.length; k++) {
      const prefix = parts.slice(0, k).join("/");
      if (!this.folders.has(prefix)) this.toggle(prefix, cx);
    }
    cx.spawn(async cx => {
      for (let i = 0; i < 60 && this.pending.size; i++) await cx.sleep(50); // the folders load first
      const row = this.rowOf(path);
      if (row >= 0) { await cx.sleep(30); this.treeScroll.scroll_to_item(row); this.treeToRow(row); }
      cx.notify();
    });
    cx.notify();
  }

  // The tree row where `target` is drawn (same walk as rows()).
  rowOf(target) {
    let n = 0, found = -1;
    const walk = prefix => {
      for (const entry of this.entries.get(prefix) ?? []) {
        if (found >= 0) return;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (path === target) { found = n; return; }
        n++;
        if (entry.dir && this.folders.has(path)) walk(path);
      }
    };
    walk("");
    return found;
  }

  // Opens every folder that holds project files (git's list: ignored ones such as node_modules stay
  // closed, as in VS Code), a few at a time.
  expandAll(cx) {
    const root = this.root, on = this.on, context = this.context;
    if (!root || this.expanding) return;
    this.expanding = true; cx.notify();
    if (this.query) this.clearSearch(cx);
    cx.spawn(async cx => {
      try {
        const files = await listFiles(root, on), dirs = new Set();
        for (const f of files) { const parts = f.split("/"); for (let k = 1; k < parts.length; k++) dirs.add(parts.slice(0, k).join("/")); }
        const todo = [...dirs].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b)).slice(0, 2000);
        for (const d of todo) this.folders.add(d);
        for (let i = 0; i < todo.length; i += 8) {
          if (!this.current(context)) return;
          await Promise.all(todo.slice(i, i + 8).filter(d => !this.entries.has(d)).map(d => this.loadFolder(d, context).catch(() => null)));
          cx.notify();
        }
      } finally { this.expanding = false; cx.notify(); }
    });
  }

  // Closes every folder and goes back to the top of the project's tree.
  collapseAll(cx) {
    for (const folder of [...this.folders]) this.entries.delete(folder);
    this.folders.clear();
    this.goRoot(cx);
  }

  // Back to the project's tree, from the top (the open file stays in the history).
  goRoot(cx) {
    if (this.file) this.go(null, cx);
    if (this.query) this.clearSearch(cx);
    this.treeScroll.scroll_to_item(0);
    cx.notify();
  }
  clearSearch(cx) { this.search.set_value(""); this.setQuery("", cx); }

  // The files the filtered tree shows, in order.
  items() { return this.filtered ?? []; }

  openHit(i, cx) {
    const item = this.items()[i];
    if (!item) return;
    this.hit = i; // the clicked result stays selected: going back shows it highlighted
    this.search.blur(); // the search stays: going back shows the results again
    this.focusOpened = item.path; // the keyboard goes to the opened file
    this.go(item.path, cx); cx.notify();
  }

  moveHit(d, cx) {
    const n = this.items().length;
    if (!n) return;
    this.hit = Math.max(0, Math.min(n - 1, this.hit + d));
    this.hitScroll.scroll_to_item(this.items()[this.hit]?.row ?? this.hit); cx.notify();
  }

  searchBox(t) {
    // Always in the header, between the title and the folder name (shown with the tree).
    return h_flex().id("files-search").flex_1().min_w(60).h(24).px(7).gap(6).items_center().rounded(5)
      .bg(t.background).border_1().border_color(this.searching ? t.accent : t.border).cursor_text()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.focus(); })
      .on_key_down((e, cx) => {
        if (e.keystroke === "escape") { this.clearSearch(cx); this.search.blur(); cx.stop_propagation(); }
        else if (e.keystroke === "down") { this.moveHit(1, cx); cx.stop_propagation(); }
        else if (e.keystroke === "up") { this.moveHit(-1, cx); cx.stop_propagation(); }
      })
      .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).child(Input.new(this.search).text_size(12).text_color(t.foreground)))
      .when(Boolean(this.query), el => el.child(iconButton("files-search-clear", "mods/workspace-chrome/x.svg", tr("clearSearch"), t,
        cx => { this.clearSearch(cx); this.search.focus(); })));
  }

  // Search results as a flat list (default) or as a tree, like Changes' "View as tree/list".
  // Kept in shared `files.searchView`.
  searchAsList() { return shared("files.searchView") !== "tree"; }
  toggleSearchView(cx) {
    setShared("files.searchView", this.searchAsList() ? "tree" : "list");
    this.hit = 0; this.hitScroll.scroll_to_item(0); cx.notify();
  }

  // The search results as a flat list, best match first: name + its folder in grey (like VS Code).
  filteredList(t) {
    const order = [], rows = [];
    for (const path of this.hits) {
      const k = order.length, cut = path.lastIndexOf("/"), name = path.slice(cut + 1), dir = cut > 0 ? path.slice(0, cut) : "";
      order.push({ path, row: rows.length });
      rows.push(h_flex().id(`fl-${path}`).h(ROW).flex_none().px(8).gap(6).items_center().rounded(4).cursor_pointer()
        .when(k === this.hit, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.openHit(k, cx))
        .tooltip(path)
        .child(image(fileIcon(name)).size(16).flex_none())
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().flex_none().max_w(260).truncate().when(Boolean(this.gitColor(path, t)), el => el.text_color(this.gitColor(path, t))).child(name))
          .when(Boolean(dir), el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir)))));
    }
    return this.hitsView(order, rows, t);
  }

  // A search result's git color (results come from git's list, so never ignored).
  gitColor(path, t) { const mark = this.marks[under(this.root, path)]; return mark ? gitColors(t)[mark] : null; }

  hitsView(order, rows, t) {
    this.filtered = order;
    if (this.hit >= order.length) this.hit = Math.max(0, order.length - 1);
    const note = this.allLoading && !this.all ? tr("searchingFiles") : !order.length ? tr("noMatches") : null;
    return v_flex().id("files-hits").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.hitScroll).p(6)
      .children(rows)
      .when(Boolean(note), el => el.child(div().p(8).text_size(12).text_color(t.dim).child(note)));
  }

  // The Files tree, filtered as you type (like VS Code's explorer filter): only files whose name
  // matches, inside their folders, all open.
  filteredTree(t) {
    if (this.searchAsList()) return this.filteredList(t);
    const paths = this.hits;
    const root = { dirs: new Map(), files: [] };
    for (const path of paths) {
      const parts = path.split("/"), name = parts.pop();
      let node = root;
      for (const p of parts) { if (!node.dirs.has(p)) node.dirs.set(p, { dirs: new Map(), files: [] }); node = node.dirs.get(p); }
      node.files.push({ path, name });
    }
    const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    const rows = [], order = [];
    const walk = (node, prefix, depth) => {
      for (const name of [...node.dirs.keys()].sort(byName)) {
        const path = prefix ? `${prefix}/${name}` : name;
        rows.push(h_flex().id(`ff-dir-${path}`).h(ROW).flex_none().pl(8 + depth * 16).pr(8).gap(6).items_center().rounded(4)
          .child(svg("mods/my-files/chevron-down.svg").size(12).flex_none().text_color(t.dim))
          .child(image(folderIcon(name, true)).size(16).flex_none())
          .child(div().flex_1().min_w(0).truncate().child(name)));
        walk(node.dirs.get(name), path, depth + 1);
      }
      for (const f of node.files.sort((a, b) => byName(a.name, b.name))) {
        const k = order.length;
        order.push({ path: f.path, row: rows.length });
        rows.push(h_flex().id(`ff-${f.path}`).h(ROW).flex_none().pl(8 + depth * 16).pr(8).gap(6).items_center().rounded(4).cursor_pointer()
          .when(k === this.hit, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.openHit(k, cx))
          .child(div().w(12).flex_none())
          .child(image(fileIcon(f.name)).size(16).flex_none())
          .child(div().flex_1().min_w(0).truncate().when(Boolean(this.gitColor(f.path, t)), el => el.text_color(this.gitColor(f.path, t))).child(f.name)));
      }
    };
    walk(root, "", 0);
    return this.hitsView(order, rows, t);
  }




  // Puts tree row `row` at the top ("smallest scroll" reveals: aim at the far edge when going down).
  treeToRow(row) {
    const h = this.treeScroll.viewport_size().height, visible = Math.max(1, Math.floor(h / ROW));
    const top = Math.floor(this.treeScroll.offset().y / ROW), n = this.treeCount;
    row = Math.max(0, Math.min(n - 1, row));
    if (row > top) this.treeScroll.scroll_to_item(Math.min(n - 1, row + visible - 1));
    else if (row < top) this.treeScroll.scroll_to_item(row);
  }

  tree(t) {
    const rows = this.rows("", 0, [], t); this.treeCount = rows.length;
    const vp = this.treeScroll.viewport_size(), cs = this.treeScroll.content_size(), off = this.treeScroll.offset().y;
    const page = Math.max(1, Math.floor(vp.height / ROW) - 1);
    return div().flex_1().min_h(0).relative()
      .on_mouse_move((e, cx) => { if (this.treeBars.mouseMove(e)) cx.notify(); })
      .on_mouse_up("left", (_e, cx) => { if (this.treeBars.mouseUp()) cx.notify(); })
      .child(v_flex().id("files-tree").size_full().overflow_y_scroll().track_scroll(this.treeScroll).p(6).children(rows)
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? tr("loadingFiles") : this.root ? tr("noFiles") : tr("noFolder")))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child(tr("filesLimited")))))
      .children([this.treeBars.bar("files-vbar", "y", t, {
        length: vp.height, view: vp.height, content: cs.height, offset: off,
        onTo: y => this.treeToRow(Math.round((y - 6) / ROW)),
        onPage: dir => this.treeToRow(Math.floor(off / ROW) + dir * page),
      })].filter(Boolean));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context) && this.file && paths.some(p => p === under(root, this.file))) this.syncOpenFile(cx);
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.dirMarks = {}; this.ignored = new Set(); this.show(null); this.back = []; this.fwd = []; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {}, dirMarks = {};
        let ignored = new Set();
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const mark = gitMark(entry.slice(0, 2)), rel = entry.slice(3);
            marks[under(root, rel)] = mark;
            // Its folders, up to the repo's root: stop where one already holds this state or a stronger one.
            for (let cut = rel.lastIndexOf("/"); cut > 0; cut = rel.lastIndexOf("/", cut - 1)) {
              const folder = under(root, rel.slice(0, cut)), was = dirMarks[folder];
              if (was && STRENGTH[was] >= STRENGTH[mark]) break;
              dirMarks[folder] = mark;
            }
          }
          // Ignored files and folders (a wholly ignored folder is one entry, so node_modules is not walked),
          // read again only after a new status scan.
          if (context.ignoredScan !== started) {
            const r = await exec("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], { cwd: root, on, timeout: 15000 }).catch(() => null);
            if (!this.current(context)) return;
            context.ignored = new Set(r?.code === 0 ? r.stdout.split("\0").filter(Boolean).slice(0, 20000).map(p => under(root, p.replace(/\/$/, ""))) : []);
            context.ignoredScan = started;
          }
          ignored = context.ignored;
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.dirMarks = dirMarks; this.ignored = ignored; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // `force`: the file changed on disk since it was opened, and the person chose to keep their version.
  async save(cx, force = false) {
    if (!this.code || !this.file || this.on || this.truncated || this.saving || this.merge) return;
    const path = this.file, text = this.currentText(), abs = under(this.root, path);
    if (text === this.original && !force) return;
    this.saving = true; cx.notify();
    try {
      const expected = force ? await readTextFile(abs) : this.original;
      await writeTextFile(abs, text, expected);
      if (this.file === path) { this.original = text; this.dirty = false; this.conflict = false; }
    } catch (e) {
      if (isSaveConflict(e) && this.file === path) this.conflict = true;
      else notify({ title: tr("couldNotSave"), body: `${path}: ${String(e?.message ?? e)}` });
    } finally { this.saving = false; cx.notify(); }
    if (!this.conflict) this.focusEditor(path, cx);
  }

  // After a save the keyboard goes back to the file (not to the terminal), once the panels have
  // redrawn: the save re-renders every mod (the tab bar's dot), which can move the keyboard away.
  focusEditor(path, cx) {
    cx.spawn(async cx => {
      for (const wait of [0, 60, 200]) {
        await cx.sleep(wait);
        if (this.file !== path) return;
        if (this.ed && this.mode === "view") this.ed.focus.focus(); else this.code?.focus();
        cx.notify();
      }
    });
  }

  // Like VS Code: an open file with no unsaved edits shows what is on disk now, keeping its place.
  // One with unsaved edits is left alone (saving it then offers to overwrite or discard).
  async syncOpenFile(cx) {
    if (!this.file || !this.code || this.dirty || this.saving || this.truncated || this.syncing || window()?.active === false) return;
    const path = this.file, root = this.root, on = this.on, context = this.context;
    this.syncing = true;
    try {
      const text = await readTextFile(under(root, path), { on }).catch(() => undefined);
      if (this.file !== path || !this.current(context) || this.dirty || text === undefined || text === this.original) return;
      if (text === null || text.includes("\0") || text.length > 400000) { this.show(path, cx); cx.notify(); return; } // gone, binary or too big now
      this.original = text;
      this.ed?.setValue(text);
      this.code.set_value(text);
      this.dirty = false; this.lines = null; this.conflict = false;
      cx.notify();
    } finally { this.syncing = false; }
  }

  // The disk's version wins: drop the edits and load the file again.
  reloadFromDisk(cx) {
    const path = this.file;
    if (!path) return;
    this.dirty = false; this.conflict = false;
    this.show(path, cx); cx.notify();
  }

  currentText() { return this.mode === "view" && this.ed ? this.ed.value() : this.code.value(); }
  updateDirty() { const d = Boolean(this.code) && this.currentText() !== this.original; if (d !== this.dirty) this.dirty = d; }

  // Browser-like history between the file list (null) and opened files: the ← / → buttons and the
  // mouse's back / forward buttons walk it.
  go(path, cx) {
    if (path === (this.file ?? null)) return;
    (this.back ??= []).push(this.file ?? null); this.fwd = [];
    this.show(path, cx);
  }
  goBack(cx) {
    if (this.back?.length) { (this.fwd ??= []).push(this.file ?? null); this.show(this.back.pop(), cx); }
    else if (this.file) { (this.fwd ??= []).push(this.file); this.show(null, cx); }
    this.focusResults();
    cx?.notify();
  }
  // Back on the file list with a search typed: the keyboard goes back to the search box.
  focusResults() { if (!this.file && this.query.trim()) this.search.focus(); }
  goForward(cx) {
    if (!this.fwd?.length) return;
    (this.back ??= []).push(this.file ?? null); this.show(this.fwd.pop(), cx);
    this.focusResults();
    cx?.notify();
  }

  show(path, cx) {
    if (this.dirty && path !== this.file) {
      notify({ title: tr("unsavedDiscarded"), body: this.file });
    }
    this.crumbMenu = false; this.conflict = false;
    this.merge?.release(); this.merge = null;
    this.code?.release(); this.code = null; this.ed?.release(); this.ed = null; this.file = path; this.fileError = null;
    this.original = null; this.dirty = false; this.truncated = false; this.mode = "edit"; this.lines = null; this.preview = false;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = langOf(path, text), hext = path.includes(".") ? path.split(".").pop() : "txt";
        this.truncated = text.length > 400000;
        // A file with conflict markers opens in our editor whatever its language, for the Accept links.
        this.mode = (supported(ext) || hasConflictMarkers(text)) && !this.truncated ? "view" : "edit";
        this.lines = null; this.fns = new Set();
        if (this.mode === "view") {
          this.ed = new CodeEditor(text, { readonly: Boolean(on), onChange: () => this.updateDirty(), ext }, cx);
          this.ed.linkAt = p => this.importLinkAt(p);
          this.ed.onLinkClick = (p, cx) => this.followImport(p, cx);
          this.ed.blocks = inlineConflicts(this.ed);
        }
        if (JS_EXTS.has(ext) && !on) this.resolveFunctions(path, text, root, context, cx);
        this.original = text;
        this.code = EditorState.new({ language: LANG[hext] ?? hext, readonly: this.truncated || Boolean(on),
          value: this.truncated ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          font_family: settings().font_family, syntax: syntaxColors(t) });
        this.codeTheme = themeKey();
        this.code.on("change", (_e, cx) => { const d = this.code.value() !== this.original; if (d !== this.dirty) { this.dirty = d; cx.notify(); } });
      } catch { if (this.file === path && this.current(context)) this.fileError = tr("cannotPreviewFile"); }
      finally { cx.notify(); }
      // Opened from a terminal link with a line: go there once it is drawn.
      const want = this.lineRequest;
      if (want && want.path === path && this.file === path) { this.lineRequest = null; this.focusOpened = null; await this.revealLine(want, cx); return; }
      // Opened from the search: put the keyboard in the file once it is drawn.
      if (this.focusOpened === path) {
        this.focusOpened = null;
        await cx.sleep(30);
        if (this.file !== path) return;
        if (this.ed && this.mode === "view") this.ed.focus.focus(); else this.code?.focus();
        cx.notify();
      }
    });
  }

  // ---------- context menu: new file / folder, cut / copy / paste, copy path, rename, delete
  // Paths here are relative to the project root ("" is the root itself).

  folderOf(target) { return target.dir ? target.path : target.path.includes("/") ? target.path.slice(0, target.path.lastIndexOf("/")) : ""; }
  join(folder, name) { return folder ? `${folder}/${name}` : name; }
  canMutate() { return Boolean(this.root) && !this.file && !this.query.trim(); }

  openMenu(target, at, cx) {
    this.sel = target.path || null; this.menu = { target, x: at?.x ?? 40, y: at?.y ?? 60 };
    this.treeFocus.focus(); cx.notify();
  }
  closeMenu(cx) { if (this.menu) { this.menu = null; cx.notify(); } }

  menuItems(target) {
    const root = !target.path, clip = Boolean(this.clip);
    return [
      { id: "new-file", label: tr("newFile"), run: cx => this.startNaming("file", target, cx) },
      { id: "new-folder", label: tr("newFolder"), run: cx => this.startNaming("folder", target, cx) },
      null,
      { id: "cut", label: tr("cut"), keys: "⌘X", off: root, run: cx => this.setClip(target, true, cx) },
      { id: "copy", label: tr("copy"), keys: "⌘C", off: root, run: cx => this.setClip(target, false, cx) },
      { id: "paste", label: tr("paste"), keys: "⌘V", off: !clip, run: cx => this.pasteInto(target, cx) },
      null,
      { id: "copy-path", label: tr("copyPath"), keys: "⌥⌘C", run: cx => cx.write_to_clipboard(target.path ? under(this.root, target.path) : this.root) },
      { id: "copy-rel", label: tr("copyRelativePath"), keys: "⌥⇧⌘C", run: cx => cx.write_to_clipboard(target.path || ".") },
      ...(root ? [] : [null,
        { id: "rename", label: tr("renameItem"), keys: "↩", run: cx => this.startNaming("rename", target, cx) },
        { id: "delete", label: tr("deleteItem"), keys: "⌘⌫", run: cx => { this.deleting = target; cx.notify(); } }]),
    ];
  }

  menuView(t) {
    const items = this.menuItems(this.menu.target), W = 250;
    const H = 12 + items.reduce((h, it) => h + (it ? 28 : 9), 0);
    const x = Math.max(4, Math.min(this.menu.x, (this.panelW ?? 400) - W - 4)), y = Math.max(4, Math.min(this.menu.y, (this.panelH ?? 600) - H - 4));
    const rows = items.map((it, k) => !it
      ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
      : h_flex().id(`files-menu-${it.id}`).h(28).flex_none().px(8).gap(9).items_center().justify_between().rounded(7)
        .text_color(it.off ? t.dim : t.foreground)
        .when(!it.off, el => el.cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.menu = null; it.run(cx); cx.notify(); }))
        .child(div().flex_1().min_w(0).truncate().child(it.label))
        .when(Boolean(it.keys), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(it.keys))));
    return div().id("files-menu-backdrop").absolute().inset_0()
      .on_mouse_down("left", (_e, cx) => this.closeMenu(cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.closeMenu(cx); })
      .child(v_flex().id("files-menu").absolute().left(x).top(y).w(W).p(5)
        .rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().text_size(12.8)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
        .children(rows));
  }

  setClip(target, move, cx) {
    if (!target.path) return;
    this.clip = { path: target.path, move }; cx.notify();
  }

  pasteInto(target, cx) {
    const clip = this.clip, folder = this.folderOf(target), root = this.root, on = this.on;
    if (!clip || !root) return;
    const from = clip.path.includes("/") ? clip.path.slice(0, clip.path.lastIndexOf("/")) : "";
    this.fileOp(cx, async () => {
      const dest = await ops.paste(under(root, clip.path), folder ? under(root, folder) : root, clip.move, on);
      if (clip.move) this.clip = null;
      const rel = dest.startsWith(root + "/") ? dest.slice(root.length + 1) : null;
      if (rel) this.sel = rel;
      return clip.move ? [from, folder] : [folder];
    }, folder);
  }

  // VS Code's inline name box: a new entry at the top of the folder, or the entry's own row on rename.
  startNaming(mode, target, cx) {
    const parent = mode === "rename" ? this.folderOf({ path: target.path, dir: false }) : this.folderOf(target);
    if (parent && !this.folders.has(parent)) this.toggle(parent, cx);
    this.naming?.input.release();
    const value = mode === "rename" ? target.path.split("/").pop() : "";
    const input = InputState.new({ value });
    this.naming = { mode, parent, path: mode === "rename" ? target.path : null, dir: mode === "folder" || (mode === "rename" && target.dir), input };
    input.on("submit", (_e, cx) => this.finishNaming(cx));
    input.on("blur", (_e, cx) => { if (this.naming?.input === input) this.finishNaming(cx); });
    cx.spawn(async cx => {
      await cx.sleep(30);
      if (this.naming?.input !== input) return;
      input.focus();
      // Rename selects the name without its extension, like VS Code.
      const dot = value.lastIndexOf(".");
      if (value && mode === "rename") input.set_selected_range?.({ start: 0, end: dot > 0 && !this.naming.dir ? dot : value.length });
      cx.notify();
    });
    cx.notify();
  }

  cancelNaming(cx) {
    const n = this.naming;
    if (!n) return;
    this.naming = null; n.input.release(); this.treeFocus.focus(); cx.notify();
  }

  finishNaming(cx) {
    const n = this.naming;
    if (!n) return;
    const name = n.input.value().trim().replace(/^\/+|\/+$/g, "");
    this.cancelNaming(cx);
    if (!name || (n.mode === "rename" && name === n.path.split("/").pop())) return;
    if (name.split("/").some(p => p === "." || p === "..")) { notify({ title: tr("fileOpFailed"), body: tr("invalidName") }); return; }
    const root = this.root, on = this.on, rel = this.join(n.parent, name), abs = under(root, rel);
    this.fileOp(cx, async () => {
      if (n.mode === "file") await ops.createFile(abs, on);
      else if (n.mode === "folder") { await ops.createFolder(abs, on); this.folders.add(rel); }
      else {
        await ops.rename(under(root, n.path), abs, on);
        for (const f of [...this.folders]) if (f === n.path || f.startsWith(n.path + "/")) { this.folders.delete(f); this.entries.delete(f); }
        if (this.clip?.path === n.path) this.clip = null;
      }
      this.sel = rel;
      return [n.parent];
    }, n.parent, n.mode === "file" ? rel : null, n.mode !== "rename");
  }

  confirmDelete(cx) {
    const target = this.deleting, root = this.root, on = this.on;
    this.deleting = null;
    if (!target?.path || !root) return;
    const parent = this.folderOf({ path: target.path, dir: false });
    this.fileOp(cx, async () => {
      await ops.remove(under(root, target.path), on);
      for (const f of [...this.folders]) if (f === target.path || f.startsWith(target.path + "/")) { this.folders.delete(f); this.entries.delete(f); }
      if (this.clip?.path === target.path) this.clip = null;
      this.sel = null;
      return [parent];
    }, parent);
  }

  deleteView(t) {
    const target = this.deleting, name = target.path.split("/").pop(), trash = ops.toTrash(this.on);
    const cancel = cx => { this.deleting = null; this.treeFocus.focus(); cx.notify(); };
    return confirmDialog("files-delete", t, {
      title: tr(target.dir ? "deleteFolderConfirm" : "deleteFileConfirm", { name }),
      lines: [tr(trash ? "deleteToTrash" : "deleteForever")],
      cancel, confirm: cx => this.confirmDelete(cx), confirmLabel: tr(trash ? "moveToTrash" : "deleteItem"),
    });
  }

  // Runs a file operation, then reloads the folders it touched (and opens `open`, a new file).
  fileOp(cx, work, show, open, reveal = true) {
    const context = this.context;
    cx.spawn(async cx => {
      try {
        const touched = await work();
        for (const folder of new Set(touched)) {
          if (!this.current(context)) return;
          if (folder && !this.folders.has(folder)) continue;
          await this.loadFolder(folder, context).catch(() => null);
        }
        if (open && this.current(context)) this.go(open, cx);
        else if (reveal && this.sel) this.revealRow(this.rowOf(this.sel));
      } catch (e) {
        notify({ title: tr("fileOpFailed"), body: String(e?.message ?? e) });
      } finally {
        if (this.current(context)) context.dirtyAt = Date.now() + 1;
        this.treeFocus.focus(); cx.notify();
      }
    });
  }

  // Scrolls only when the row is off screen, and only as far as needed: a row already in view stays put.
  revealRow(row) {
    if (row < 0) return;
    const h = this.treeScroll.viewport_size().height, off = this.treeScroll.offset().y;
    const y = 6 + row * ROW; // the tree's top padding, then the rows
    if (y < off || y + ROW > off + h) this.treeScroll.scroll_to_item(row);
  }

  // Shortcuts while the tree has the keyboard (after a click on it), as in VS Code's explorer.
  treeKey(e, cx) {
    if (this.deleting) {
      if (e.key === "escape") { this.deleting = null; cx.notify(); return true; }
      if (e.key === "enter") { this.confirmDelete(cx); return true; }
      return false;
    }
    if (this.menu && e.key === "escape") { this.closeMenu(cx); return true; }
    if (!this.treeFocus.is_focused() || !this.canMutate()) return false;
    const m = e.modifiers, cmd = m.platform && !m.control, k = e.key.toLowerCase();
    const target = this.sel ? { path: this.sel, dir: this.isDir(this.sel) } : { path: "", dir: true };
    if (cmd && m.alt && k === "c") { cx.write_to_clipboard(m.shift ? (target.path || ".") : target.path ? under(this.root, target.path) : this.root); return true; }
    if (cmd && !m.alt && !m.shift) {
      if (k === "x") { this.setClip(target, true, cx); return true; }
      if (k === "c") { this.setClip(target, false, cx); return true; }
      if (k === "v") { this.pasteInto(target, cx); return true; }
      if (k === "backspace" && target.path) { this.deleting = target; cx.notify(); return true; }
    }
    if (!cmd && !m.alt && k === "enter" && target.path) { this.startNaming("rename", target, cx); return true; }
    return false;
  }

  isDir(path) {
    const cut = path.lastIndexOf("/"), parent = cut > 0 ? path.slice(0, cut) : "", name = path.slice(cut + 1);
    return Boolean(this.entries.get(parent)?.find(e => e.name === name)?.dir);
  }

  // The inline name box, drawn as a tree row.
  namingRow(t, depth, dir, key) {
    return h_flex().id(`file-naming-${key}`).h(ROW).flex_none().pl(8 + depth * 16).pr(8).gap(6).items_center()
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.cancelNaming(cx); } })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(dir ? svg("mods/my-files/chevron-right.svg").size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(image(dir ? folderIcon("", false) : fileIcon(this.naming.input.value() || "file")).size(16).flex_none())
      .child(div().flex_1().min_w(0).h(22).px(4).flex().items_center().rounded(3).border_1().border_color(t.accent).bg(t.background)
        .child(Input.new(this.naming.input).text_size(13).text_color(t.foreground)));
  }

  // `hidden`: inside a git-ignored folder (its names are dimmed too).
  rows(prefix, depth, out, t, hidden = false) {
    if (out.length >= TOTAL || depth > 40) return out;
    const n = this.naming, git = gitColors(t);
    if (n && n.mode !== "rename" && n.parent === prefix) out.push(this.namingRow(t, depth, n.dir, "new"));
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), abs = under(this.root, path);
      const mark = entry.dir ? this.dirMarks[abs] : this.marks[abs], ignored = hidden || this.ignored.has(abs);
      // Like VS Code: the name takes the git state's color; ignored entries are dimmed.
      const color = mark ? git[mark] : ignored ? git.ignored : null;
      if (n?.mode === "rename" && n.path === path) { out.push(this.namingRow(t, depth, entry.dir, "rename")); if (entry.dir && open) this.rows(path, depth + 1, out, t, ignored); continue; }
      const cut = this.clip?.move && this.clip.path === path;
      out.push(h_flex().id(`file-${path}`).h(ROW).flex_none().pl(8 + depth * 16).pr(8).gap(6).items_center().rounded(4).cursor_pointer().hover(s => s.bg(t.hover))
        .when(this.sel === path, el => el.bg(t.selected)).when(cut, el => el.opacity(0.5))
        .on_mouse_down("right", (_e, _cx) => { this.rightTarget = { path, dir: entry.dir }; })
        .on_click((_e, cx) => { this.sel = path; this.treeFocus.focus(); entry.dir ? this.toggle(path, cx) : this.go(path, cx); })
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(entry.dir ? folderIcon(entry.name, open) : fileIcon(entry.name)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().when(Boolean(color), el => el.text_color(color)).child(entry.name))
        // A file shows its letter; a folder holding changes, a dot.
        .when(Boolean(mark) && !entry.dir, el => el.child(div().id(`file-git-${path}`).flex_none().w(14).text_size(11).text_color(color)
          .tooltip(tr(GIT_TIP[mark])).child(mark)))
        .when(Boolean(mark) && entry.dir, el => el.child(div().id(`file-git-${path}`).flex_none().w(14).h_full().flex().items_center().justify_center()
          .tooltip(tr("gitFolderChanges")).child(div().size(6).rounded_full().bg(color)))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, ignored);
    }
    return out;
  }

  // VS Code's merge editor for the open file's conflicts, at conflict `k`.
  openMerge(cx, k = 0) {
    if (!this.ed || this.on || !this.ed.conflicts?.length) return;
    const path = this.file, ed = this.ed, ext = langOf(path, this.original ?? "");
    this.merge?.release();
    const merge = this.merge = new MergeEditor({
      path, root: this.root, on: this.on, text: ed.value(), ext, expected: this.original,
      onDone: (text, cx) => {
        if (this.merge !== merge) return;
        merge.release(); this.merge = null;
        if (this.file === path && this.ed === ed) {
          this.original = text; ed.setValue(text); this.code?.set_value(text); this.dirty = false;
          this.focusEditor(path, cx);
        }
        if (this.context) this.context.dirtyAt = Date.now() + 1; // the tree's git marks
        cx.notify();
      },
      onClose: cx => { if (this.merge === merge) { merge.release(); this.merge = null; this.focusEditor(path, cx); } cx.notify(); },
    }, cx);
    merge.revealSoon(k, cx);
    cx.notify();
  }

  // Text the JS grammar leaves uncaptured (object keys, members, method calls, the decorator @).
  baseColor() {
    const ext = this.file?.includes(".") ? this.file.split(".").pop() : "";
    return (LANG[ext] ?? ext) === "js" ? syntaxColors(theme()).member ?? null : null;
  }

  async openInVSCode(cx) {
    if (!this.file || this.on) return;
    try {
      const r = await exec("open", ["-a", "Visual Studio Code", under(this.root, this.file)]);
      if (r.code !== 0) throw new Error(r.stderr || "open failed");
    } catch (e) { notify({ title: tr("couldNotOpenVSCode"), body: String(e) }); }
  }

  // Colors for the custom viewer: One Dark Pro exactly, else derived from the theme.
  viewColors() {
    const t = theme();
    if (String(t.background).toLowerCase() === "#23272e") return { ...ONE_DARK, selection: "#3d4555", lineHighlight: "#2c313a", cursor: "#528bff" };
    return { text: t.foreground, keyword: t.ansi5, string: t.ansi2, comment: t.dim, number: t.ansi3, literal: t.ansi3,
      func: t.ansi4, type: t.ansi3, variable: t.ansi1, property: t.ansi1, punct: t.foreground, operator: t.ansi6, regex: t.ansi6, escape: t.ansi6 };
  }

  // Like VS Code's semantic colors: names that hold functions (declared here or exported as
  // functions by the file or package they're imported from) are painted as functions.
  resolveFunctions(path, text, root, context, cx) {
    const norm = p => { const out = []; for (const x of p.split("/")) { if (x === "..") out.pop(); else if (x && x !== ".") out.push(x); } return out.join("/"); };
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const bySpec = new Map();
    for (const im of importedNames(text)) (bySpec.get(im.spec) ?? bySpec.set(im.spec, []).get(im.spec)).push(im);
    cx.spawn(async cx => {
      const fns = declaredFunctions(text);
      for (const [spec, names] of bySpec) {
        try {
          if (spec.startsWith(".")) {
            const base = norm(`${dir}/${spec}`);
            for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}/index.ts`, `${base}/index.js`]) {
              const src = await readTextFile(under(root, cand)).catch(() => null);
              if (!src) continue;
              const exported = declaredFunctions(src, true);
              for (const n of names) if (exported.has(n.imported)) fns.add(n.local);
              break;
            }
          } else {
            const pkg = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
            const alt = names.map(n => n.imported.replace(/\$/g, "\\$")).join("|");
            const r = await exec("grep", ["-rhoE", `declare (function|const) (${alt})\\b( *: *(\\(|<|[A-Za-z_.]*(Fn|Function)\\b))?`, "--include=*.d.ts", under(root, `node_modules/${pkg}`)]);
            const found = new Set();
            for (const line of r.stdout.split("\n")) {
              const m = /declare (function|const) ([\w$]+)\b( *: *(?:[(<]|[A-Za-z_.]*(?:Fn|Function)\b))?/.exec(line);
              if (m && (m[1] === "function" || m[3])) found.add(m[2]);
            }
            for (const n of names) if (found.has(n.imported)) fns.add(n.local);
          }
        } catch {}
      }
      if (this.file !== path || this.context !== context) return;
      this.fns = fns; this.lines = null; cx.notify();
    });
  }

  setMode(mode, cx) {
    if (!this.code || !this.ed || mode === this.mode) return;
    if (mode === "edit") { this.code.set_value(this.ed.value()); this.mode = mode; this.code.focus(); }
    else { this.ed.setValue(this.code.value()); this.mode = mode; this.ed.focus.focus(); }
    this.updateDirty(); cx.notify();
  }

  // Markdown files (README.md…) can be read rendered, like VS Code's preview; SVGs shown as an image.
  canPreview() { return Boolean(this.file && this.code && !this.merge && /\.(md|markdown|mdx|svg)$/i.test(this.file)); }
  isSvg() { return /\.svg$/i.test(this.file ?? ""); }
  previewText() { return this.ed && this.mode === "view" ? this.ed.value() : this.code?.value() ?? ""; }

  // The preview shows the text being edited, unsaved changes included.
  markdownPreview(t) {
    if (this.isSvg()) return this.svgPreview(t);
    const text = this.previewText();
    return div().id("files-preview-area").flex_1().min_h(0).relative().overflow_hidden().bg(t.background)
      .child(div().absolute().inset_0().px(24).py(16).text_size(14).text_color(t.foreground)
        .child(TextView.markdown(`files-md-${this.file}`, text).selectable(true).scrollable(true).size_full()));
  }

  // Herdr only draws images from its own folder: the SVG (as edited) is copied to
  // mods/my-files/.preview/<hash>.svg and shown from there; the previous copy is removed.
  // The text can't change while the preview is up (it takes the editor's place).
  prepareSvg(cx) {
    const text = this.previewText();
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    const name = `${(h >>> 0).toString(36)}.svg`, old = this.svgName, dir = `${appHome()}/mods/my-files/.preview`;
    if (name === old && this.svgReady === name) return;
    this.svgName = name; this.svgReady = null;
    cx.spawn(async cx => {
      try {
        await exec("mkdir", ["-p", dir]);
        await writeTextFile(`${dir}/${name}`, text, null).catch(() => null); // already there: same text
        if (old && old !== name) exec("rm", ["-f", `${dir}/${old}`]).catch(() => null);
        if (this.svgName === name) this.svgReady = name;
      } catch { if (this.svgName === name) this.svgReady = false; }
      cx.notify();
    });
  }

  svgPreview(t) {
    const name = this.svgName, ready = name && this.svgReady === name;
    return div().id("files-preview-area").flex_1().min_h(0).relative().overflow_hidden().bg(t.background)
      .child(div().absolute().inset_0().p(24).flex().items_center().justify_center()
        .child(ready ? image(`mods/my-files/.preview/${name}`).size_full()
          : div().text_color(t.dim).child(this.svgReady === false ? tr("cannotPreviewFile") : tr("loadingFile"))));
  }

  viewer(t, font) {
    return this.ed.render(t, font, this.viewColors(), this.fns ?? new Set(), { onSave: cx => this.save(cx) });
  }

  retheme() {
    if (!this.code || this.codeTheme === themeKey()) return;
    const value = this.code.value(), range = this.code.selected_range(), ext = this.file.includes(".") ? this.file.split(".").pop() : "txt";
    const old = this.code;
    this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: this.truncated || Boolean(this.on), value,
      font_family: settings().font_family, syntax: syntaxColors(theme()) });
    this.code.set_selected_range(range);
    this.code.on("change", (_e, cx) => { const d = this.code.value() !== this.original; if (d !== this.dirty) { this.dirty = d; cx.notify(); } });
    old.release();
    this.codeTheme = themeKey();
  }

  render(cx) {
    this.retheme();
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(settings().font_size ?? 13)
      .track_focus(this.treeFocus)
      .on_size_change((s, cx) => { const z = settings().zoom || 1; this.panelW = s.width / z; this.panelH = s.height / z; })
      .on_key_down((e, cx) => { if (this.treeKey(e, cx)) cx.stop_propagation(); })
      // Right click on the tree: its menu, for the row under the mouse or the project root.
      .on_mouse_down("right", (e, cx) => {
        const target = this.rightTarget; this.rightTarget = null;
        if (!this.canMutate() || this.naming) return;
        cx.stop_propagation();
        this.openMenu(target ?? { path: "", dir: true }, e.local_position, cx);
      })
      .on_mouse_down("back", (_e, cx) => { cx.stop_propagation(); this.goBack(cx); })
      .on_mouse_down("forward", (_e, cx) => { cx.stop_propagation(); this.goForward(cx); })
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file) || this.back?.length > 0 || this.fwd?.length > 0, el => el.child(h_flex().gap(2)
          .child(iconButton("files-back", "arrow-left", tr("back"), t, cx => this.goBack(cx), Boolean(this.file) || this.back?.length > 0))
          .child(iconButton("files-forward", "arrow-right", tr("forward"), t, cx => this.goForward(cx), this.fwd?.length > 0))))
        .child(iconButton("files-home", "home", tr("projectRoot"), t, cx => this.goRoot(cx)))
        .when(!this.file, el => el.child(this.searchBox(t)))
        // With a search, its results as a tree or a list (like Changes' "View as tree/list").
        .when(!this.file && Boolean(this.query.trim()), el => el.child(iconButton("files-search-view",
          this.searchAsList() ? "list-tree" : "list", this.searchAsList() ? tr("viewAsTree") : tr("viewAsList"), t,
          cx => this.toggleSearchView(cx))))
        // VS Code's "Collapse Folders in View" (in place of the project's name, at the user's request).
        .when(!this.file, el => el.child(h_flex().gap(2)
          .child(iconButton("files-expand", "expand-all", tr("expandFolders"), t, cx => this.expandAll(cx), !this.expanding))
          .child(iconButton("files-collapse", "collapse-all", tr("collapseFolders"), t, cx => this.collapseAll(cx)))))
        .when(Boolean(this.file), el => el.child(this.breadcrumb(t)))
        // Markdown: VS Code's "Open Preview" / back to the source.
        .when(this.canPreview(), el => el.child(iconButton("files-preview", this.preview ? "code" : "preview",
          this.preview ? tr("showSource") : tr("openPreview"), t, cx => { this.preview = !this.preview; if (this.preview && this.isSvg()) this.prepareSvg(cx); cx.notify(); })))
        .when(Boolean(this.code) && this.dirty, el => el.child(div().id("files-save").flex_none().px(8).py(2).rounded(6).cursor_pointer().bg(t.hover).text_size(12)
          .on_click((_e, cx) => { this.save(cx); }).child(this.saving ? tr("saving") : tr("save"))))
        .when(Boolean(this.file) && !this.on, el => el.child(div().id("files-vscode").flex_none().px(8).py(2).rounded(6).cursor_pointer().hover(s => s.bg(t.hover)).text_size(12).text_color(t.muted)
          .on_click((_e, cx) => { this.openInVSCode(cx); }).child(tr("vscode")))))
      // With text in the header's search, the tree shows only the matching files.
      .when(!this.file, el => el.child(this.query.trim() ? this.filteredTree(t) : this.tree(t)))
      .when(Boolean(this.file), el => el.child(this.merge
        ? this.merge.render(t, settings(), this.viewColors())
        : this.preview && this.canPreview()
        ? this.markdownPreview(t)
        : this.code && this.ed && this.mode === "view"
        ? this.viewer(t, font)
        : this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0).when(Boolean(this.baseColor()), el => el.text_color(this.baseColor()))
        : div().p(12).text_color(t.dim).child(this.fileError || tr("loadingFile"))))
      // A file with conflict markers: VS Code's "Resolve in Merge Editor".
      .when(Boolean(this.file && !this.merge && !this.on && this.ed && this.mode === "view" && this.ed.conflicts?.length), el =>
        el.child(resolveButton("files-merge", t, cx => this.openMerge(cx))))
      .when(Boolean(this.file && this.conflict), el => el.child(conflictBanner("files-conflict", t, this.file.split("/").pop(), {
        busy: this.saving, overwrite: cx => this.save(cx, true), discard: cx => this.reloadFromDisk(cx),
        dismiss: cx => { this.conflict = false; cx.notify(); } })))
      .when(Boolean(this.file && this.crumbMenu), el => el.child(this.crumbMenuView(t, bare ? 32 : 40)))
      .when(Boolean(this.menu) && this.canMutate(), el => el.child(this.menuView(t)))
      .when(Boolean(this.deleting), el => el.child(this.deleteView(t)));
  }
}
