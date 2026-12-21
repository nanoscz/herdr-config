import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, v_virtual_list, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { AutoBars, BAR } from "./scrollbar.js";
import { fileIcon, folderIcon } from "./icons.js";
import { iconButton, conflictBanner, isSaveConflict, confirmDialog } from "./ui.js";

// List row height, the same as the Files tree: VS Code's 22px + 20%.
const ROW = 26;
// Default height of the file list above the diff; the user drags the divider to change it.
const LIST_HEIGHT = 240;
// The divider's grab area, and the least room the list and the diff keep.
const SPLIT = 5, LIST_MIN = ROW + 18, DIFF_MIN = 80;
import { tr, lang } from "./i18n.js";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, props, nextCommand, notify, shared, setShared } from "herdr";
import { CodeEditor } from "./editor.js";
import { MergeEditor, inlineConflicts, resolveButton, hasConflictMarkers } from "./merge.js";
import { diffLines } from "./diff.js";
import { highlightFile, supported, ONE_DARK, langOf } from "./highlight.js";

// An error's lines split into text and the commands it suggests: an indented line
// ("    git commit --allow-empty") or a quoted command ('git cherry-pick --skip', `npm i`).
const CMD = /(['"`])((?:git|npm|npx|yarn|pnpm|bun|gh|glab)\s[^'"`]+)\1/g;
const noteParts = note => String(note).replace(/\r\n?/g, "\n").split("\n").map(line => {
  const ind = /^(\s{2,})(\S.*?)\s*$/.exec(line);
  if (ind) return [{ cmd: ind[2] }];
  const parts = []; let at = 0;
  for (const m of line.matchAll(CMD)) {
    if (m.index > at) parts.push({ text: line.slice(at, m.index) });
    parts.push({ cmd: m[2].trim() }); at = m.index + m[0].length;
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
});

// Code colors for diffs: One Dark Pro exactly, else derived from the theme.
function codeColors(t) {
  if (String(t.background).toLowerCase() === "#23272e") return ONE_DARK;
  return { text: t.foreground, keyword: t.ansi5, string: t.ansi2, comment: t.dim, number: t.ansi3, literal: t.ansi3,
    func: t.ansi4, type: t.ansi3, variable: t.ansi1, property: t.ansi1, punct: t.foreground, operator: t.ansi6, regex: t.ansi6, escape: t.ansi6 };
}

// Highlights each hunk twice (old side: context + removed; new side: context + added) so multi-line
// strings and comments stay right, then hands each diff row its runs.
function highlightDiff(rows, colors, ext) {
  let start = 0;
  const flush = end => {
    const sides = { old: [], next: [] };
    for (let i = start; i < end; i++) {
      const r = rows[i];
      if (r.kind === " " || r.kind === "-") sides.old.push(i);
      if (r.kind === " " || r.kind === "+") sides.next.push(i);
    }
    for (const idx of [sides.old, sides.next]) {
      if (!idx.length) continue;
      const lines = highlightFile(idx.map(i => rows[i].text).join("\n"), ext, colors) ?? [];
      idx.forEach((i, k) => { if (!rows[i].runs || rows[i].kind !== " " || idx === sides.next) rows[i].runs = lines[k] ?? []; });
    }
  };
  rows.forEach((r, i) => { if (r.kind === "@") { flush(i); start = i + 1; } });
  flush(rows.length);
}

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
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.round(size * 1.44), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.message = ""; this.handle = cx.focus_handle();
    this.stashes = []; this.stashFiles = new Map(); this.stashOpen = null;
    this.makeInput("");
    this.refresh(cx);
    cx.spawn(async cx => { for (;;) { const c = await nextCommand(); if (c === "save") await this.saveEdit(cx); cx.notify(); } });
    cx.timer.every(500, cx => {
      if (this.inputLang !== lang() && !this.typing) { this.makeInput(this.message); cx.notify(); }
      this.refreshIfDue(cx);
    });
    // The file list's rounded scrollbar (scrollbar.js): shows while it scrolls, then fades.
    this.listScroll = ScrollHandle.new(); this.listBars = new AutoBars();
    cx.timer.every(50, cx => { if (this.listBars.tick(this.listScroll.offset().y)) cx.notify(); });
    // The diff gets the same rounded bars as the Files editor; its horizontal scroll is ours (diffX).
    this.diffScroll = VirtualListScrollHandle.new(); this.diffBars = new AutoBars(); this.diffX = 0; this.diffW = 0; this.diffH = 0;
    cx.timer.every(50, cx => { if (this.diffBars.tick({ x: this.diffX, y: this.diffScroll.offset().y })) cx.notify(); });
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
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

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = []; this.open = null;
      this.setLines([]); this.message = ""; this.input.set_value(""); this.mergeMsg = null; this.sync = null; this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.stashes = []; this.stashFiles = new Map(); this.stashOpen = null; this.droppingStash = null;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.setLines([]); this.open = null; this.error = tr("notGit"); this.publishCount(0); return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        // Staged (HEAD → index) and unstaged (index → working tree) counts, kept apart for the two groups.
        const side = { staged: {}, changes: {} };
        const results = !tracked ? [] : [["staged", await git(["diff", "--cached", "--numstat", "-z", "--no-renames"])], ["changes", await git(["diff", "--numstat", "-z", "--no-renames"])]];
        for (const [which, result] of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            side[which][path] = { add: Number(a) || 0, del: Number(d) || 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          // VS Code's two groups: X (index) feeds "Staged Changes", Y (working tree) feeds "Changes".
          const [X, Y] = xy;
          const staged = fresh || conflict || X === " " ? null : { status: X === "A" ? "A" : X === "D" ? "D" : "M", ...(side.staged[path] ?? { add: 0, del: 0 }) };
          const unstaged = fresh ? { status: "U", ...stat } : conflict ? { status: "!", ...stat }
            : Y === " " ? null : { status: Y === "D" ? "D" : "M", ...(side.changes[path] ?? { add: 0, del: 0 }) };
          files.push({ path, status: s, fresh, ...stat, staged, unstaged });
        }
        // A cherry-pick, merge or revert waiting for its commit leaves its message in MERGE_MSG (VS Code
        // pre-fills the commit box with it). Comment lines (# Conflicts: …) are dropped, as git commit does.
        let mergeMsg = null;
        const msgPath = await git(["rev-parse", "--git-path", "MERGE_MSG"]).catch(() => null);
        if (msgPath?.code === 0) {
          const p = msgPath.stdout.trim();
          const text = await readTextFile(p.startsWith("/") ? p : `${root}/${p}`, { on }).catch(() => null);
          const full = (text ?? "").split(/\r?\n/).filter(l => !l.startsWith("#")).join("\n").trim();
          if (full) mergeMsg = { full, subject: full.split("\n")[0].trim() };
        }
        // VS Code's Sync Changes / Publish Branch: commits ahead of / behind the branch's upstream (as
        // of the last fetch), or a branch with no upstream yet and a remote to publish it to.
        let sync = null;
        const branch = (await git(["branch", "--show-current"])).stdout?.trim();
        if (branch && (await git(["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0) {
          const up = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
          if (up.code === 0) {
            const [ahead, behind] = (await git(["rev-list", "--left-right", "--count", "HEAD...@{u}"])).stdout.trim().split(/\s+/).map(Number);
            sync = { branch, upstream: up.stdout.trim(), ahead: ahead || 0, behind: behind || 0 };
          } else {
            const remotes = (await git(["remote"])).stdout.split("\n").filter(Boolean);
            if (remotes.length) sync = { branch, publish: remotes.includes("origin") ? "origin" : remotes[0] };
          }
        }
        // git stash list: newest first. Keyed by commit (stash@{n} shifts when one is dropped).
        const sl = await git(["stash", "list", "--format=%H%x1f%gd%x1f%gs%x1f%cr"]);
        const stashes = sl.code !== 0 ? [] : sl.stdout.split("\n").filter(Boolean).map(l => {
          const [hash, ref, msg, when] = l.split("\x1f");
          return { hash, ref, msg: msg ?? "", when: when ?? "" };
        });
        if (!this.current(context)) return;
        this.stashes = stashes;
        for (const h of [...this.stashFiles.keys()]) if (!stashes.some(x => x.hash === h)) this.stashFiles.delete(h);
        if (this.stashOpen && !stashes.some(x => x.hash === this.stashOpen.hash)) { this.stashOpen = null; this.setLines([]); }
        this.sync = sync;
        this.applyMergeMessage(mergeMsg);
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        this.publishCount(entries.length);
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another.
        if (!this.open && !this.closed && !this.stashOpen && files.length) { this.open = files[0].path; this.openSec = null; }
        if (this.open) { // the open file left the group it was opened from: show it from the other one
          const f = files.find(x => x.path === this.open), sec = this.secOf(f);
          if (sec !== this.openSec && !(this.edit && this.edit.dirty)) { this.openSec = sec; if (sec === "staged") this.closeEdit(); }
        }
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (this.current(context)) this.setLines([tr("cannotPreviewDiff")]); }
          if (this.current(context) && !this.hunks && !(this.edit && this.edit.dirty)) this.startEdit(cx);
        }
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = [tr("cannotPreviewFile")];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", ...(this.openSec === "staged" ? ["--cached"] : this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? tr("binaryChanged") : tr("noTextDiff")] : all.slice(first);
    }
    if (this.current(context) && this.open === path) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
    // Conflict markers on disk: "Resolve in Merge Editor" shows in "Changes only" too (no editor there).
    if (this.openSec !== "staged" && !on) {
      const disk = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (this.current(context) && this.open === path) this.conflictDisk = disk && !disk.includes("\0") && hasConflictMarkers(disk) ? { path, disk } : null;
    } else if (this.open === path) this.conflictDisk = null;
    // Highlight both whole files, so a hunk that starts inside a tag, string or comment keeps its colors.
    const ext = langOf(path);
    if (this.colors && supported(ext) && this.open === path && (file.add + file.del) < 2000) {
      const next = this.openSec === "staged"
        ? await exec("git", [...READ, "show", `:./${path}`], { cwd: root, on }).then(r => r.code === 0 ? r.stdout : null, () => null)
        : await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      let old = "";
      if (this.hasHead && !file.fresh) {
        const r = await exec("git", [...READ, "show", `HEAD:./${path}`], { cwd: root, on }).catch(() => null);
        old = r?.code === 0 ? r.stdout : "";
      }
      if (!this.current(context) || this.open !== path || next === null) return;
      if (next.length > 30000 || old.length > 30000) return;   // too big to highlight whole: keep the per-hunk colors
      const C = this.colors, hNew = highlightFile(next, ext, C), hOld = highlightFile(old, ext, C);
      for (const row of this.rows) {
        if (row.number === undefined) continue;
        const runs = (row.kind === "-" ? hOld : hNew)?.[row.number - 1];
        if (runs && runs.map(([x]) => x).join("") === row.text) row.runs = runs;   // only when the text matches
      }
    }
  }

  setLines(lines) {
    this.rows = diffRows(lines); this.diffX = 0;
    const ext = langOf(this.stashOpen?.path ?? this.open ?? "");
    this.colors = null;
    if (supported(ext)) { this.colors = codeColors(theme()); highlightDiff(this.rows, this.colors, ext); }
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  // ---------- editing the open file, with the diff drawn around it (like VS Code's inline diff editor)
  editColors() {
    const C = this.colors ?? codeColors(theme());
    return { ...C, selection: "#3d4555", lineHighlight: "#2c313a", cursor: "#528bff", added: "#2a4a42", removed: "#4b1d22" };
  }

  closeEdit() {
    this.merge?.release(); this.merge = null;
    if (!this.edit) return;
    if (this.edit.dirty) notify({ title: tr("unsavedDiscarded"), body: this.edit.path });
    this.edit.ed.release(); this.edit = null;
  }

  startEdit(cx) {
    const path = this.open, file = this.files.find(f => f.path === path), root = this.root, on = this.on, context = this.context;
    if (!path || !file || on) return;
    if (file.status === "D") return;
    if (this.openSec === "staged") return; // the staged view is a read-only diff, as in VS Code
    this.editTried = path;
    cx.spawn(async cx => {
      const disk = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (disk === null || disk.includes("\0") || disk.length > 2000000) return;
      // A conflicted file opens without the diff, with VS Code's Accept links on each conflict and the
      // merge editor: git's unmerged files, and files still holding conflict markers after git add.
      const conflicted = file.status === "U" || hasConflictMarkers(disk);
      // The diff is drawn against the index (what is staged), as VS Code does: staging a block
      // makes it leave the diff. A file that isn't in the index compares with nothing.
      const r = await exec("git", [...READ, "show", `:./${path}`], { cwd: root, on }).catch(() => null);
      const old = r?.code === 0 ? r.stdout : "";
      if (!this.current(context) || this.open !== path) return;
      const same = this.edit && this.edit.path === path && this.edit.conflicted === conflicted;
      if (same && this.edit.base !== old) this.edit.setBase(old); // staged elsewhere: redraw the diff
      if (same && (this.edit.disk === disk || this.edit.dirty)) { cx.notify(); return; } // nothing new on disk
      const keep = same ? { cursor: this.edit.ed.cursor } : null;
      const lang = langOf(path, disk);
      const edit = { path, disk, dirty: false, conflicted };
      edit.setBase = text => {
        const C = this.editColors();
        edit.base = text;
        edit.crlf = /\r\n/.test(text);
        edit.oldLines = text === "" ? [] : text.replace(/\r\n?/g, "\n").split("\n");
        const runs = text.length <= 30000 ? (highlightFile(text, lang, C) ?? []) : [];
        edit.runsOf = i => runs[i] ?? [[edit.oldLines[i] ?? "", C.text]];
        if (edit.ed) { edit.ed.decoVersion = -1; edit.ed.view = null; }
      };
      edit.setBase(old);
      edit.ed = new CodeEditor(disk, {
        ext: lang,
        onChange: () => { edit.dirty = edit.ed.value() !== edit.disk; },
      ...(conflicted ? {} : {
        decorate: lines => {
          const d = diffLines(edit.oldLines, lines);
          if (!d) return { added: new Set(), removed: new Map() };
          const removed = new Map();
          for (const [j, list] of d.removed) removed.set(j, list.map(edit.runsOf));
          return { added: d.added, removed };
        },
        hunkActions: [
          { icon: "mods/my-files/undo.svg", tip: tr("revertBlock"), run: h => edit.ed.replaceLines(h.newStart, h.newEnd, edit.oldLines.slice(h.oldStart, h.oldEnd)) },
          { icon: "mods/workspace-chrome/plus.svg", tip: tr("stageBlock"), run: (h, cx) => this.stageBlock(edit, h, cx) },
        ],
      }),
      }, cx);
      if (conflicted) edit.ed.blocks = inlineConflicts(edit.ed);
      if (keep) { this.edit.ed.release(); this.edit = null; }
      this.closeEdit();
      this.edit = edit;
      if (keep) { edit.ed.cursor = { line: Math.min(keep.cursor.line, edit.ed.lines.length - 1), col: 0 }; edit.ed.layout(); edit.ed.focus.focus(); cx.notify(); return; }
      // Start at the first change.
      const view = edit.ed.layout();
      if (view) {
        const first = view.rows.findIndex(r => r.line === undefined || edit.ed.deco?.added.has(r.line));
        if (first > 0) {
          const row = view.rows[first];
          if (row.line !== undefined) edit.ed.cursor = { line: row.line, col: 0 };
          else { const next = view.rows.slice(first).find(r => r.line !== undefined); if (next) edit.ed.cursor = { line: next.line, col: 0 }; }
          edit.firstChange = first;
        }
      }
      edit.ed.focus.focus();
      cx.notify();
      // The list must be drawn once before it can scroll.
      if (edit.firstChange !== undefined) { await cx.sleep(60); if (this.edit === edit) { edit.ed.scroll.scroll_to_item(edit.firstChange, "center"); cx.notify(); } }
    });
  }

  // VS Code's merge editor for the open file's conflicts, at conflict `k`. Complete Merge saves and
  // stages the file, which then leaves the conflicts.
  // From the full-file editor (its buffer), or from "Changes only" (the file on disk).
  openMerge(cx, k = 0) {
    const edit = this.edit?.path === this.open && this.edit.conflicted && this.edit.ed.conflicts?.length ? this.edit : null;
    const src = edit ? { path: edit.path, text: edit.ed.value(), disk: edit.disk }
      : this.conflictDisk?.path === this.open ? { path: this.open, text: this.conflictDisk.disk, disk: this.conflictDisk.disk } : null;
    if (!src || this.on) return;
    this.merge?.release();
    const merge = this.merge = new MergeEditor({
      path: src.path, root: this.root, on: this.on, text: src.text, ext: langOf(src.path, src.disk), expected: src.disk,
      onDone: (_text, cx) => {
        if (this.merge !== merge) return;
        // The file moves to Staged Changes: carry on with the next file of its group (or the one before
        // it, for the last), as listed, rather than losing the selection.
        const sec = this.openSec ?? "changes", list = this.secOrder(sec), at = list.findIndex(f => f.path === src.path);
        const next = at < 0 ? null : (list[at + 1] ?? list[at - 1])?.path ?? null;
        if (edit && this.edit === edit) { edit.dirty = false; this.closeEdit(); } else { merge.release(); this.merge = null; }
        if (next) {
          this.open = null; this.goSec(next, sec, cx);
          const row = this.tree().rows.findIndex(r => !r.head && !r.dir && r.sec === sec && r.f.path === next);
          if (row >= 0) this.listScroll?.scroll_to_item(row); // keep it in view
        } else {
          // It was the group's last file: nothing selected ("Select a file…"), not its staged diff.
          this.open = null; this.openSec = null; this.closed = true; this.conflictDisk = null; this.setLines([]);
        }
        this.refresh(cx, true); cx.notify();
      },
      onClose: cx => { if (this.merge === merge) { merge.release(); this.merge = null; if (edit && this.edit === edit) edit.ed.focus.focus(); } cx.notify(); },
    }, cx);
    merge.revealSoon(k, cx);
    cx.notify();
  }

  // Stages one block: the index gets its text with only this block of the buffer applied.
  stageBlock(edit, h, cx) {
    const root = this.root, on = this.on, path = edit.path;
    const next = [...edit.oldLines.slice(0, h.oldStart), ...edit.ed.lines.slice(h.newStart, h.newEnd), ...edit.oldLines.slice(h.oldEnd)];
    const text = next.join(edit.crlf ? "\r\n" : "\n");
    cx.spawn(async cx => {
      let tmp = null;
      const git = async args => {
        const r = await exec("git", args, { cwd: root, on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        return r.stdout.trim();
      };
      try {
        tmp = (await exec("mktemp", [], { on })).stdout.trim();
        await writeTextFile(tmp, text, ""); // mktemp made it empty
        const sha = await git(["hash-object", "-w", `--path=${path}`, tmp]);
        const listed = await git(["ls-files", "-s", "--", path]);
        const mode = listed.split(/\s/)[0] || "100644";
        await git(["update-index", "--add", "--cacheinfo", `${mode},${sha},${path}`]);
        if (this.edit === edit) edit.setBase(text);
        this.refresh(cx, true);
      } catch (e) {
        notify({ title: tr("couldNotStage"), body: `${path}: ${String(e)}` });
      } finally {
        if (tmp) await exec("rm", ["-f", tmp], { on }).catch(() => null);
        cx.notify();
      }
    });
  }

  // `force`: the file changed on disk since it was opened, and the person chose to keep their version.
  async saveEdit(cx, force = false) {
    const edit = this.edit;
    if (!edit || (!edit.dirty && !force) || edit.saving || this.merge) return;
    const text = edit.ed.value(), abs = `${this.root}/${edit.path}`;
    edit.saving = true; cx.notify();
    try {
      const expected = force ? await readTextFile(abs, { on: this.on }) : edit.disk;
      await writeTextFile(abs, text, expected);
      edit.disk = text; edit.dirty = false; edit.conflict = false;
      this.refresh(cx, true);
    } catch (e) {
      if (isSaveConflict(e)) edit.conflict = true;
      else notify({ title: tr("couldNotSave"), body: `${edit.path}: ${String(e?.message ?? e)}` });
    } finally { edit.saving = false; cx.notify(); }
    // The keyboard goes back to the file after a save (not to the terminal), once the panels have redrawn.
    if (!edit.conflict) cx.spawn(async cx => {
      for (const wait of [0, 60, 200]) { await cx.sleep(wait); if (this.edit !== edit) return; edit.ed.focus.focus(); cx.notify(); }
    });
  }

  // The disk's version wins: drop the edits and open the file again from disk.
  reloadEdit(cx) {
    const edit = this.edit;
    if (!edit) return;
    edit.dirty = false; this.closeEdit(); this.startEdit(cx); cx.notify();
  }

  // The mouse's back / forward buttons and the ← / → buttons step through the changed files in list
  // order: the previous / next file (from none open: the last / first).
  go(path, cx) { this.pick(path, cx); }
  step(dir, cx) {
    const n = this.files.length;
    if (!n) return;
    const order = this.tree().order;
    const at = order.findIndex(o => o.f.path === this.open);
    const next = at < 0 ? (dir > 0 ? 0 : n - 1) : at + dir;
    if (next < 0 || next >= n) return;
    const { f: { path }, sec } = order[next];
    for (const d of [...(this.collapsed ?? [])]) if (d === `#${sec}` || path.startsWith(d.slice(sec.length + 1) + "/") && d.startsWith(`${sec}:`)) this.collapsed.delete(d); // unfold it
    this.open = null; this.openSec = sec; this.pick(path, cx);
    const row = this.tree().rows.findIndex(r => !r.head && !r.dir && r.sec === sec && r.f.path === path);
    if (row >= 0) this.listScroll?.scroll_to_item(row); // keep it in view
    cx?.notify();
  }
  goBack(cx) { this.step(-1, cx); }
  goForward(cx) { this.step(1, cx); }

  pick(path, cx) {
    this.closeEdit(); this.stashOpen = null;
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null; this.conflictDisk = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (this.current(context) && this.open === path) this.note = tr("cannotPreviewDiffError", { error: e }); }
      if (this.current(context) && this.open === path && !this.hunks) this.startEdit(cx);
      cx.notify();
    });
    cx.notify();
  }

  // Puts MERGE_MSG's first line in an empty commit box (the box is one line; committing that line
  // commits the whole message). Takes it away again once the operation ends, if left untouched.
  applyMergeMessage(m) {
    const prev = this.mergeMsg;
    this.mergeMsg = m;
    if (this.typing || m?.full === prev?.full) return;
    const untouched = !this.message.trim() || (prev && this.message.trim() === prev.subject);
    if (!untouched) return;
    const value = m ? m.subject : "";
    if (this.message !== value) { this.message = value; this.input.set_value(value); }
  }

  // What the commit button turns into with nothing to commit: Sync Changes (pull, then push) or
  // Publish Branch (push -u), as in VS Code. Null when the branch is up to date.
  syncAction() {
    const s = this.sync;
    if (!s || this.files.length || this.message.trim() || this.mergeMsg) return null;
    if (s.publish) return { label: tr("publishBranch"), busy: tr("publishing"), tip: tr("publishTip", { branch: s.branch, remote: s.publish }) };
    if (!s.ahead && !s.behind) return null;
    const counts = [s.ahead ? `${s.ahead}↑` : "", s.behind ? `${s.behind}↓` : ""].filter(Boolean).join(" ");
    return { label: `${tr("syncChanges")} ${counts}`, busy: tr("syncing"), tip: tr("syncTip", { upstream: s.upstream }) };
  }

  syncChanges(cx) {
    const s = this.sync;
    if (!s || !this.root || this.busy) return;
    const root = this.root, on = this.on, context = this.context;
    this.busy = true; this.note = null; cx.notify();
    cx.spawn(async cx => {
      // No terminal to ask for a password in: git fails with its message instead of waiting.
      const run = async args => {
        const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "git", ...args], { cwd: root, on, timeout: 120000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        return r.stdout.trim();
      };
      try {
        if (s.publish) await run(["push", "-u", s.publish, s.branch]);
        else {
          if (s.behind) await run(["pull", "--no-edit"]);
          if (Number(await run(["rev-list", "--count", "@{u}..HEAD"])) > 0) await run(["push"]);
        }
      } catch (e) { if (this.current(context)) this.note = tr(s.publish ? "publishFailed" : "syncFailed", { error: e?.message ?? e }); }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
  }

  noteView(t) {
    const mono = settings().font_family ?? "JetBrains Mono";
    let k = 0;
    const chip = cmd => {
      const id = `changes-note-cmd-${k++}`, done = this.copiedCmd === cmd;
      return h_flex().id(id).flex_none().max_w_full().gap(6).px(6).py(1).items_center().rounded(4)
        .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).font_family(mono)
        .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tr(done ? "copied" : "copyCommand"))
        .on_click((_e, cx) => { cx.stop_propagation(); this.copyCommand(cmd, cx); })
        .child(div().min_w(0).truncate().child(cmd))
        .child(svg(done ? "mods/workspace-chrome/check.svg" : "mods/my-files/copy.svg").size(11).flex_none().text_color(done ? t.ansi2 : t.dim));
    };
    return v_flex().px(10).pb(8).gap(3).text_size(11).text_color(t.ansi1)
      .children(noteParts(this.note).map(parts => !parts.length ? div().h(6)
        : h_flex().flex_wrap().items_center().gap(2).children(parts.map(p => p.cmd ? chip(p.cmd) : div().child(p.text)))));
  }

  copyCommand(cmd, cx) {
    cx.write_to_clipboard(cmd);
    this.copiedCmd = cmd; cx.notify();
    cx.spawn(async cx => { await cx.sleep(1500); if (this.copiedCmd === cmd) { this.copiedCmd = null; cx.notify(); } });
  }

  // VS Code's "Generate Commit Message": the claude CLI (print mode, a fast model) writes a one-line
  // conventional commit title for what Commit would take (the staged changes, or everything when
  // nothing is staged), in the style of the last commits. It goes into the commit box to review.
  generateMessage(cx) {
    const root = this.root, on = this.on, context = this.context;
    if (!root || this.generating || this.busy || !this.files.length) return;
    this.note = null;
    const prompt = [
      "Write the commit message title for the git diff given on standard input.",
      "It MUST be a Conventional Commit: <type>(<scope>): <description>",
      "- type: exactly one of feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert",
      "- scope: the main area touched (a module, component or folder name in kebab-case); omit the parentheses only if no single area fits",
      "- description: English, imperative mood, lowercase first letter, no trailing period",
      "- one line, at most 72 characters in total",
      "Recent commit titles of the repository, as a guide for the scopes in use:",
      "{LOG}",
      "Reply with the title only: no quotes, no code fences, no explanation.",
    ].join("\n");
    const script = [
      'log=$(git log -15 --format=%s 2>/dev/null)',
      'p=$(printf %s "$1" | awk -v l="$log" \'{ if ($0 == "{LOG}") print l; else print }\')',
      'if git diff --cached --quiet; then { git diff HEAD --stat; git ls-files --others --exclude-standard | sed "s/^/new file: /"; git diff HEAD; }',
      'else { git diff --cached --stat; git diff --cached; }; fi | head -c 60000 |',
      // In the background with its pid in a file, so Stop can kill it (exec can't be cancelled).
      'claude -p --model haiku --no-session-persistence --strict-mcp-config "$p" &',
      'pid=$!; f="${TMPDIR:-/tmp}/herdr-commit-msg-$2.pid"; echo $pid > "$f"',
      'wait $pid; code=$?; rm -f "$f"; exit $code',
    ].join("\n");
    const run = this.generating = { token: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, on };
    // Always a Conventional Commit: a reply that isn't one is asked for again, then forced into shape.
    const CONV = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._\/-]+\))?!?: \S.*$/;
    const clean = out => (out || "").replace(/```[a-z]*/gi, "").split("\n").map(l => l.trim().replace(/^["'`]+|["'`]+$/g, "")).find(Boolean);
    const shape = line => {
      const m = /^(\w+)(\([^)]*\))?(!)?:\s*(.+)$/.exec(line);
      const types = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"];
      const valid = Boolean(m && types.includes(m[1].toLowerCase()));
      const type = valid ? m[1].toLowerCase() : "chore";
      const scope = valid && m[2] ? m[2].toLowerCase().replace(/\s+/g, "-") : "";
      // Not a known type ("update: x"): the whole line is the description ("chore: update x").
      let desc = (valid ? m[4] : line.replace(/^(\w+)(\([^)]*\))?!?:\s*/, "$1 ")).trim().replace(/\.$/, "");
      desc = desc.charAt(0).toLowerCase() + desc.slice(1);
      return `${type}${scope}${valid && m[3] ? "!" : ""}: ${desc}`;
    };
    cx.spawn(async cx => {
      try {
        let line = null;
        for (let attempt = 0; attempt < 2 && !(line && CONV.test(line)); attempt++) {
          const ask = attempt ? `${prompt}\nYour previous answer "${line}" was not a valid Conventional Commit. Answer again following the format exactly.` : prompt;
          const r = await exec("sh", ["-c", script, "generate", ask, run.token], { cwd: root, on, timeout: 120000 });
          if (!this.current(context) || this.generating !== run) return; // stopped, or another folder
          const got = clean(r.stdout);
          if (r.code !== 0 || !got) throw new Error((r.stderr || r.stdout || "no output").trim().split("\n").slice(-6).join("\n"));
          line = got;
        }
        if (!CONV.test(line)) line = shape(line);
        this.message = line.slice(0, 200); this.input.set_value(this.message);
      } catch (e) { if (this.current(context) && this.generating === run) this.note = tr("generateFailed", { error: e?.message ?? e }); }
      finally { if (this.generating === run) this.generating = null; cx.notify(); }
    });
    cx.notify();
  }

  // Stops the generation: kills the claude process (its pid file) and forgets the run.
  stopGenerate(cx) {
    const run = this.generating;
    if (!run) return;
    this.generating = null; cx.notify();
    exec("sh", ["-c", 'f="${TMPDIR:-/tmp}/herdr-commit-msg-$1.pid"; [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null; rm -f "$f"; exit 0', "stop", run.token], { on: run.on }).catch(() => null);
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const typed = this.message.trim(), m = this.mergeMsg;
    // The pre-filled first line stands for MERGE_MSG's whole message (its body too).
    const root = this.root, on = this.on, context = this.context, message = m && typed === m.subject ? m.full : typed;
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        // Like VS Code: with something staged, commit just that; with nothing staged, commit everything.
        const staged = await exec("git", ["diff", "--cached", "--quiet"], { cwd: root, on });
        const steps = staged.code === 1 ? [["commit", "-m", message]] : [["add", "-A"], ["commit", "-m", message]];
        for (const args of steps) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = tr("commitFailed", { error: e }); }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // The divider between the file list and the diff, drawn here so it takes the theme's accent on
  // hover and while dragged, like the Spaces / Agents divider. The height is kept in changes.listHeight.
  listHeight() {
    const want = this.splitDrag?.h ?? shared("changes.listHeight") ?? LIST_HEIGHT;
    const max = this.splitH ? this.splitH - SPLIT - DIFF_MIN : want;
    return Math.round(Math.max(LIST_MIN, Math.min(max, want)));
  }
  splitMove(e, cx) {
    const d = this.splitDrag;
    if (!d) return;
    if (e.pressed_button !== "left") return this.splitEnd(cx);
    d.h = d.from + (e.position.y - d.start) / (settings().zoom || 1);
    cx.notify();
  }
  splitEnd(cx) {
    if (!this.splitDrag) return;
    const h = this.listHeight();
    this.splitDrag = null;
    setShared("changes.listHeight", h);
    cx.notify();
  }
  splitHandle(t) {
    const lit = Boolean(this.splitDrag || this.splitHover);
    return div().id("changes-split-handle").h(SPLIT).flex_none().flex().items_center().cursor_row_resize()
      .on_hover((hovered, cx) => { if (this.splitHover !== hovered) { this.splitHover = hovered; cx.notify(); } })
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.splitDrag = { start: e.position.y, from: this.listHeight() };
        cx.notify();
      })
      .child(div().w_full().h(1).bg(lit ? t.accent : t.border));
  }

  // Width of the widest diff row: line number, gap, +/− mark, gap, text and a little air.
  diffWidth(size) { return this.gutter(size) + 22 + Math.ceil(this.longest * charWidth(size)) + 20; }
  diffMaxX(size) { return Math.max(0, this.diffWidth(size) - this.diffW); }
  setDiffX(x, size) { this.diffX = Math.max(0, Math.min(this.diffMaxX(size), x)); }
  diffToRow(row) { this.diffScroll.scroll_to_item(Math.max(0, Math.min(this.rows.length - 1, row)), "top"); }

  // Rounded scrollbars (scrollbar.js), like the Files editor: only when the diff doesn't fit, and only while active.
  diffBarsView(t, size) {
    const W = this.diffW, H = this.diffH, lh = rowHeight(size);
    if (!W || !H) return [];
    const contentH = this.rows.length * lh, maxX = this.diffMaxX(size), needY = contentH > H + 1, needX = maxX > 0;
    const off = this.diffScroll.offset().y, rows = Math.max(1, Math.floor(H / lh) - 1);
    return [
      this.diffBars.bar("changes-diff-vbar", "y", t, {
        length: H - (needX ? BAR + 2 : 0), view: H, content: contentH, offset: off,
        onTo: y => this.diffToRow(Math.round(y / lh)),
        onPage: dir => this.diffToRow(Math.floor(off / lh) + dir * rows),
      }),
      this.diffBars.bar("changes-diff-hbar", "x", t, {
        length: W - (needY ? BAR + 2 : 0), view: W, content: W + maxX, offset: this.diffX,
        onTo: x => this.setDiffX(x, size), onPage: dir => this.setDiffX(this.diffX + dir * W * 0.9, size),
      }),
    ].filter(Boolean);
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text, runs }, t, size) {
    const height = rowHeight(size), C = this.colors;
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    // VS Code's diff look: whole-line red/green backgrounds and a +/− mark after the line number.
    const bg = kind === "+" ? (C ? "#2a4a42" : t.ansi2 + "18") : kind === "-" ? (C ? "#4b1d22" : t.ansi1 + "18") : null;
    return h_flex().w_full().h(height).flex_none().gap(6).when(Boolean(bg), (e) => e.bg(bg))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : kind === "-" ? "−" : String(number)))
      .child(div().w(10).flex_none().text_color(t.dim).child(kind === "+" ? "+" : ""))
      .child(C && runs
        ? h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_color(C.text).children(runs.map(([x, col]) => div().flex_none().text_color(col).child(x)))
        : div().flex_1().min_w(0).truncate().child(text));
  }

  // Puts list row `row` at the top ("smallest scroll" reveals: aim at the far edge when going down).
  // The changed files as a tree, like VS Code's "View as Tree": folders first, then files, by name;
  // a folder holding only one folder is joined with it ("src/app/core"). Returns the visible rows and
  // every file in tree order (for stepping with back / forward).
  // "list" (default) or "tree", remembered across restarts.
  asTree() { return shared("changes.view") === "tree"; }

  // How many files changed, for the badge on the tab bar's Changes button (my-sheet-tabs).
  // Written only when it changes: every mod re-renders on a shared write.
  publishCount(n) { if (shared("changes.count") !== n) setShared("changes.count", n); }

  // The group a file is shown from when nothing says otherwise: "Changes" first, like VS Code.
  secOf(f) { return !f ? null : f.unstaged ? "changes" : f.staged ? "staged" : null; }

  groups() {
    const staged = this.files.filter(f => f.staged), changes = this.files.filter(f => f.unstaged), out = [];
    if (staged.length) out.push({ key: "staged", label: tr("stagedChanges"), files: staged });
    if (changes.length) out.push({ key: "changes", label: tr("changesGroup"), files: changes });
    return out;
  }

  // A group's files in display order (as a list or as a tree), folded folders included.
  secOrder(sec) {
    const g = this.groups().find(g => g.key === sec);
    if (!g) return [];
    return this.asTree() ? this.treeRows(g.files, g.key).order : g.files;
  }

  // The visible rows (group headers, folders, files) and every file in display order ({ f, sec }),
  // for stepping with back / forward.
  tree() {
    const rows = [], order = [], seen = new Set();
    for (const g of this.groups()) {
      const open = !this.collapsed?.has(`#${g.key}`);
      rows.push({ head: true, g, open });
      const sub = this.asTree() ? this.treeRows(g.files, g.key) : { rows: g.files.map(f => ({ dir: false, f, depth: 0, list: true })), order: g.files };
      for (const r of sub.rows) { r.sec = g.key; if (!r.dir) r.st = g.key === "staged" ? r.f.staged : r.f.unstaged; if (open) rows.push(r); }
      for (const f of sub.order) if (!seen.has(f.path)) { seen.add(f.path); order.push({ f, sec: g.key }); }
    }
    return { rows, order };
  }

  // One group as a tree: folders first, then files, by name; a folder holding only one folder is
  // joined with it ("src/app/core"), like VS Code's "View as Tree".
  treeRows(files, sec) {
    const root = { dirs: new Map(), files: [] };
    for (const f of files) {
      const parts = f.path.split("/"); parts.pop();
      let node = root;
      for (const p of parts) { if (!node.dirs.has(p)) node.dirs.set(p, { dirs: new Map(), files: [] }); node = node.dirs.get(p); }
      node.files.push(f);
    }
    const rows = [], order = [];
    const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    const walk = (node, prefix, depth, visible) => {
      for (const name of [...node.dirs.keys()].sort(byName)) {
        let child = node.dirs.get(name), label = name, path = prefix ? `${prefix}/${name}` : name;
        while (child.files.length === 0 && child.dirs.size === 1) { // compact a chain of single folders
          const [k, v] = [...child.dirs][0];
          label += `/${k}`; path += `/${k}`; child = v;
        }
        const key = `${sec}:${path}`, open = !this.collapsed?.has(key);
        if (visible) rows.push({ dir: true, path, key, label, last: label.split("/").pop(), depth, open });
        walk(child, path, depth + 1, visible && open);
      }
      for (const f of [...node.files].sort((a, b) => byName(a.path.split("/").pop(), b.path.split("/").pop()))) {
        order.push(f);
        if (visible) rows.push({ dir: false, f, depth });
      }
    };
    walk(root, "", 0, true);
    return { rows, order };
  }

  toggleDir(key, cx) {
    this.collapsed ??= new Set();
    this.collapsed.has(key) ? this.collapsed.delete(key) : this.collapsed.add(key);
    cx.notify();
  }

  // Opens a file from one group (the same file can be in both).
  goSec(path, sec, cx) {
    if (this.open === path && this.openSec !== sec) this.open = null;
    this.openSec = sec;
    this.pick(path, cx);
  }

  // Runs one git command on the repository, then reloads the list.
  gitRun(args, cx) {
    const root = this.root, on = this.on;
    if (!root) return;
    cx.spawn(async cx => {
      const r = await exec("git", args, { cwd: root, on }).catch(e => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) notify({ title: tr("gitFailed"), body: (r.stderr || r.stdout || "").trim() });
      this.refresh(cx, true); cx.notify();
    });
  }
  stageFile(path, cx) { this.gitRun(["add", "--", path], cx); }
  unstageFile(path, cx) { this.gitRun(this.hasHead ? ["restore", "--staged", "--", path] : ["rm", "--cached", "-q", "--", path], cx); }
  stageAll(cx) { this.gitRun(["add", "-A"], cx); }
  unstageAll(cx) { this.gitRun(this.hasHead ? ["reset", "-q"] : ["rm", "-r", "--cached", "-q", "."], cx); }

  // VS Code's "Discard All Changes" on the Changes group: tracked files go back to their staged (or
  // committed) version, untracked ones are deleted (to the Trash on this Mac). Staged changes stay.
  // Conflicted files (a stash pop or merge that stopped) go back to their HEAD version, index
  // included, which also clears the conflict. Asks first (discarding).
  discardPlan() {
    const one = this.discarding?.path;
    const files = this.files.filter(f => f.unstaged && (!one || f.path === one));
    const clean = files.filter(f => f.unstaged.status !== "!");
    return { tracked: clean.filter(f => !f.fresh).map(f => f.path), untracked: clean.filter(f => f.fresh).map(f => f.path),
      conflicted: files.filter(f => f.unstaged.status === "!").map(f => f.path) };
  }

  discardAll(cx) {
    const root = this.root, on = this.on, { tracked, untracked, conflicted } = this.discardPlan();
    this.discarding = null;
    if (!root || (!tracked.length && !untracked.length && !conflicted.length)) return;
    // The open file's edits are being thrown away too.
    if (this.edit && [...tracked, ...untracked, ...conflicted].includes(this.edit.path)) { this.edit.ed.release(); this.edit = null; }
    this.discardBusy = true; cx.notify();
    cx.spawn(async cx => {
      const chunks = list => { const out = []; for (let i = 0; i < list.length; i += 200) out.push(list.slice(i, i + 200)); return out; };
      const trash = !on && window()?.platform === "macos";
      try {
        for (const paths of chunks(tracked)) {
          const r = await exec("git", ["restore", "--worktree", "--", ...paths], { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        // Conflicted: HEAD's version in the index and on disk. One that HEAD doesn't have (added on
        // the other side) is removed from the index and from disk.
        for (const path of conflicted) {
          const inHead = this.hasHead && (await exec("git", ["cat-file", "-e", `HEAD:${path}`], { cwd: root, on })).code === 0;
          const r = inHead
            ? await exec("git", ["checkout", "HEAD", "--", path], { cwd: root, on })
            : await exec("git", ["rm", "-f", "-q", "--", path], { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        for (const paths of chunks(untracked)) {
          const r = trash
            ? await exec("sh", ["-c", 'if [ -x /usr/bin/trash ]; then /usr/bin/trash "$@"; else rm -f -- "$@"; fi', "discard", ...paths], { cwd: root, on })
            : await exec("rm", ["-f", "--", ...paths], { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
      } catch (e) {
        notify({ title: tr("discardFailed"), body: String(e?.message ?? e) });
      } finally {
        this.discardBusy = false; this.refresh(cx, true); this.handle.focus(); cx.notify();
      }
    });
  }

  discardView(t) {
    const { tracked, untracked, conflicted } = this.discardPlan(), trash = !this.on && window()?.platform === "macos", one = this.discarding?.path;
    const lines = [];
    if (conflicted.length) lines.push(tr("discardConflicted", { n: conflicted.length }));
    if (tracked.length) lines.push(tr("discardTracked", { n: tracked.length }));
    if (untracked.length) lines.push(tr(trash ? "discardUntrackedTrash" : "discardUntrackedForever", { n: untracked.length }));
    lines.push(tr("discardKeepsStaged"));
    return confirmDialog("changes-discard", t, {
      title: one ? tr("discardFileConfirm", { name: one.split("/").pop() }) : tr("discardAllConfirm"), lines,
      cancel: cx => { this.discarding = null; cx.notify(); },
      confirm: cx => this.discardAll(cx), confirmLabel: tr(one ? "discardFile" : "discardAll"),
    });
  }

  // ---------- stashes (VS Code's Stash / Apply / Pop / Drop, and browsing what each one holds)
  // `git stash push`: every change, untracked files included (or only the staged ones). The commit
  // box's text, when there is one, becomes the stash message.
  stashPush(cx, staged = false) {
    const msg = this.message.trim();
    const args = ["stash", "push", ...(staged ? ["--staged"] : ["--include-untracked"]), ...(msg ? ["-m", msg] : [])];
    this.stashRun(args, cx, () => { if (msg) { this.message = ""; this.input.set_value(""); } });
  }
  // Runs a stash command; a failure (a pop that conflicts…) shows in the note, commands copyable.
  stashRun(args, cx, done) {
    const root = this.root, on = this.on, context = this.context;
    if (!root || this.busy) return;
    if (this.edit?.dirty) { notify({ title: tr("gitFailed"), body: tr("stashSaveFirst") }); return; }
    this.busy = true; this.note = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("git", args, { cwd: root, on });
        if (!this.current(context)) return;
        if (r.code !== 0) this.note = tr("stashFailed", { error: (r.stderr || r.stdout || "").trim() });
        else done?.();
      } catch (e) { if (this.current(context)) this.note = tr("stashFailed", { error: String(e?.message ?? e) }); }
      finally {
        this.busy = false;
        // The open file may have changed on disk: reopen it from what git now says.
        if (!this.showStashes) { this.closeEdit(); this.open = null; this.closed = false; this.setLines([]); }
        else if (this.beforeStashes) this.beforeStashes.open = null; // the files changed: start again from the first
        this.refresh(cx, true); cx.notify();
      }
    });
  }
  stashApply(st, cx) { this.stashRun(["stash", "apply", st.ref], cx); }
  stashPop(st, cx) { this.stashRun(["stash", "pop", st.ref], cx); }
  stashDrop(st, cx) {
    this.droppingStash = null;
    if (this.stashOpen?.hash === st.hash) { this.stashOpen = null; this.setLines([]); }
    this.stashRun(["stash", "drop", st.ref], cx);
  }

  // The Stashes modal: stashes and their files on the left, the picked file's diff on the right.
  // It borrows the diff view, so the open file is put back when it closes.
  toggleStashes(cx) {
    if (!this.showStashes) {
      if (this.edit?.dirty) { notify({ title: tr("stashes"), body: tr("stashSaveFirst") }); return; }
      this.showStashes = true; this.beforeStashes = { open: this.open, sec: this.openSec };
      this.handle.focus(); cx.notify(); return;
    }
    this.showStashes = false; this.droppingStash = null;
    const back = this.beforeStashes; this.beforeStashes = null;
    if (this.stashOpen) {
      this.stashOpen = null; this.setLines([]); this.open = null; this.closed = false;
      if (back?.open && this.files.some(f => f.path === back.open)) { this.openSec = back.sec; this.pick(back.open, cx); }
      else this.refresh(cx, true);
    }
    cx.notify();
  }

  stashListRows() {
    const rows = [];
    for (const st of this.stashes) {
      const unfolded = this.stashUnfolded?.has(st.hash), files = this.stashFiles.get(st.hash);
      rows.push({ stash: st, open: unfolded });
      if (!unfolded) continue;
      if (!files || files.loading) rows.push({ stashNote: tr("loadingChanges"), st });
      else if (files.error) rows.push({ stashNote: files.error, st });
      else if (this.stashTree()) for (const r of this.treeRows(files, `stash:${st.hash}`).rows) rows.push(r.dir ? { stashDir: r, st } : { stashFile: r.f, st, depth: r.depth, tree: true });
      else for (const f of files) rows.push({ stashFile: f, st });
    }
    return rows;
  }
  // Stash files as a tree or a list: the Changes list's choice until switched here.
  stashTree() { return this.stashView ? this.stashView === "tree" : this.asTree(); }

  stashModal(t, size) {
    const close = cx => this.toggleStashes(cx), rows = this.stashListRows(), open = this.stashOpen;
    return div().id("stash-backdrop").absolute().inset_0().bg("#00000066")
      .on_mouse_down("left", (_e, cx) => close(cx))
      .child(v_flex().id("stash-modal").absolute().top(16).bottom(16).left(16).right(16).rounded(10).overflow_hidden()
        .bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().h(40).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
          .child(svg("mods/my-files/stash.svg").size(14).flex_none().text_color(t.dim))
          .child(div().font_semibold().child(tr("stashes")))
          .child(div().px(6).rounded(9).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(this.stashes.length)))
          .child(div().flex_1())
          .child(iconButton("stash-view", this.stashTree() ? "list" : "list-tree", this.stashTree() ? tr("viewAsList") : tr("viewAsTree"), t,
            cx => { this.stashView = this.stashTree() ? "list" : "tree"; cx.notify(); }))
          .child(iconButton("stash-push", "stash", tr(this.message.trim() ? "stashWithMessage" : "stashAll"), t, cx => this.stashPush(cx), this.files.length > 0 && !this.busy))
          .child(iconButton("stash-close", "mods/workspace-chrome/x.svg", tr("closeStashes"), t, close)))
        .child(h_flex().flex_1().min_h(0).items_stretch()
          .child(v_flex().id("stash-list").w(440).flex_none().h_full().overflow_y_scroll().p(6).border_r(1).border_color(t.border)
            .children(rows.map(r => this.stashRows(r, t)))
            .when(!this.stashes.length, e => e.child(div().p(8).text_color(t.dim).child(tr("noStashes")))))
          .child(v_flex().flex_1().min_w(0).h_full()
            .when(Boolean(open), e => e
              .child(h_flex().flex_none().h(30).px(12).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
                .child(div().min_w(0).truncate().text_color(t.dim).child(open?.path ?? ""))
                .child(div().flex_1())
                .child(div().px(8).py(1).text_color(t.dim).child(tr("stashReadOnly", { ref: open?.ref ?? "" }))))
              .child(this.diffArea(t, size)))
            .when(!open, e => e.child(div().p(12).text_size(12).text_color(t.dim).child(tr("stashPickFile")))))));
  }

  toggleStash(st, cx) {
    this.stashUnfolded ??= new Set();
    if (this.stashUnfolded.has(st.hash)) { this.stashUnfolded.delete(st.hash); cx.notify(); return; }
    this.stashUnfolded.add(st.hash);
    if (!this.stashFiles.has(st.hash)) this.loadStashFiles(st, cx);
    cx.notify();
  }

  // A stash commit's first parent is HEAD when it was made; it holds the tracked changes, and its
  // third parent (when there is one) the untracked files.
  loadStashFiles(st, cx) {
    const root = this.root, on = this.on, context = this.context, h = st.hash;
    const git = args => exec("git", [...READ, ...args], { cwd: root, on });
    this.stashFiles.set(h, { loading: true });
    cx.spawn(async cx => {
      try {
        const r = await git(["diff", "--name-status", "--no-renames", "-z", `${h}^1`, h]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        const parts = r.stdout.split("\0"), files = [];
        for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) files.push({ path: parts[i + 1], status: parts[i][0] === "D" ? "D" : parts[i][0] === "A" ? "A" : "M" });
        if ((await git(["rev-parse", "--verify", "--quiet", `${h}^3`])).code === 0) {
          const u = await git(["ls-tree", "-r", "--name-only", "-z", `${h}^3`]);
          for (const path of u.stdout.split("\0").filter(Boolean)) files.push({ path, status: "U", untracked: true });
        }
        files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
        if (this.current(context)) this.stashFiles.set(h, files);
      } catch (e) { if (this.current(context)) this.stashFiles.set(h, { error: String(e?.message ?? e) }); }
      cx.notify();
    });
  }

  // Shows one file of a stash in the diff area, read-only.
  openStashFile(st, f, cx) {
    this.closeEdit();
    this.open = null; this.closed = true; this.note = null; this.conflictDisk = null;
    this.stashOpen = { hash: st.hash, ref: st.ref, path: f.path };
    this.setLines([]);
    const root = this.root, on = this.on, context = this.context, h = st.hash, want = this.stashOpen;
    cx.spawn(async cx => {
      let lines;
      try {
        if (f.untracked) {
          const r = await exec("git", [...READ, "show", `${h}^3:${f.path}`], { cwd: root, on });
          if (r.code !== 0) throw new Error(r.stderr.trim());
          const text = r.stdout;
          lines = text.includes("\0") ? ["Binary file · no text diff"]
            : [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
        } else {
          const r = await exec("git", [...READ, "diff", "--no-ext-diff", "--no-textconv", "--no-color", `${h}^1`, h, "--", f.path], { cwd: root, on });
          if (r.code !== 0) throw new Error(r.stderr.trim());
          const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex(l => l.startsWith("@@"));
          lines = first < 0 ? [tr("noTextDiff")] : all.slice(first);
        }
      } catch (e) { lines = [tr("cannotPreviewDiffError", { error: e?.message ?? e })]; }
      if (this.current(context) && this.stashOpen === want) this.setLines(lines.slice(0, 1500).map(l => l.length > 4000 ? l.slice(0, 4000) + "… (line truncated)" : l));
      cx.notify();
    });
    cx.notify();
  }

  stashRows(r, t) {
    if (r.stash) {
      const st = r.stash, on = !this.busy;
      // Two lines (message, then ref · age); the chevron and buttons line up with the first one.
      const top = el => h_flex().h(22).flex_none().items_center().child(el);
      return h_flex().id(`stash-${st.hash}`).flex_none().pl(8).pr(6).py(3).gap(6).items_start().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggleStash(st, cx)).tooltip(`${st.ref} · ${st.msg}`)
        .child(top(svg(`mods/my-files/chevron-${r.open ? "down" : "right"}.svg`).size(12).text_color(t.dim)))
        .child(v_flex().flex_1().min_w(0).overflow_hidden()
          .child(h_flex().h(22).items_center().child(div().w_full().truncate().child(st.msg.replace(/^On [^:]+: /, ""))))
          .child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(`${st.ref} · ${st.when}`)))
        .child(h_flex().h(22).flex_none().gap(2).items_center()
          .child(iconButton(`stash-apply-${st.hash}`, "stash-apply", tr("stashApply"), t, cx => this.stashApply(st, cx), on))
          .child(iconButton(`stash-pop-${st.hash}`, "stash-pop", tr("stashPop"), t, cx => this.stashPop(st, cx), on))
          .child(iconButton(`stash-drop-${st.hash}`, "trash", tr("stashDrop"), t, cx => { this.droppingStash = st; this.handle.focus(); cx.notify(); }, on)));
    }
    if (r.stashNote) return div().id(`stash-note-${r.st.hash}`).h(ROW).flex_none().pl(44).flex().items_center().text_size(11.5).text_color(t.dim).child(r.stashNote);
    if (r.stashDir) {
      const d = r.stashDir;
      return h_flex().id(`stash-dir-${d.key}`).h(ROW).flex_none().pl(28 + d.depth * 16).pr(8).gap(6).items_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggleDir(d.key, cx))
        .child(svg(`mods/my-files/chevron-${d.open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(image(folderIcon(d.last, d.open)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(d.label));
    }
    const f = r.stashFile, st = r.st, name = f.path.split("/").pop();
    const selected = this.stashOpen?.hash === st.hash && this.stashOpen.path === f.path;
    return h_flex().id(`stash-file-${st.hash}-${f.path}`).h(ROW).flex_none().pl(r.tree ? 28 + r.depth * 16 + 18 : 44).pr(8).gap(6).items_center().rounded(4).cursor_pointer()
      .when(selected, e => e.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.openStashFile(st, f, cx))
      .child(image(fileIcon(name)).size(16).flex_none())
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().max_w(260).truncate().when(f.status === "D", e => e.line_through()).child(name))
        .when(!r.tree, el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(f.path.split("/").slice(0, -1).join("/")))))
      .child(div().w(12).flex_none().text_right().text_size(11).text_color(f.status === "A" || f.status === "U" ? t.ansi2 : f.status === "D" ? t.ansi1 : t.blocked).child(f.status));
  }

  dropStashView(t) {
    const st = this.droppingStash;
    return confirmDialog("changes-stash-drop", t, {
      title: tr("stashDropConfirm", { ref: st.ref }), lines: [st.msg, tr("stashDropForever")],
      cancel: cx => { this.droppingStash = null; cx.notify(); },
      confirm: cx => this.stashDrop(st, cx), confirmLabel: tr("stashDrop"),
    });
  }

  // A small square button inside a row; it does not open or fold the row.
  rowAction(id, icon, tip, t, run) { return iconButton(id, icon === "+" ? "mods/workspace-chrome/plus.svg" : "mods/workspace-chrome/minus.svg", tip, t, run); }


  // A row's buttons show only while the pointer is over it (invisible keeps their room: no jump).
  hoverTrack(id) { return (over, cx) => { if (over) { if (this.hoverRow !== id) { this.hoverRow = id; cx.notify(); } } else if (this.hoverRow === id) { this.hoverRow = null; cx.notify(); } }; }
  onHover(id, el) { return el.when(this.hoverRow !== id, e => e.invisible()); }

  listRow(r, t) {
    if (r.head) {
      const g = r.g, staged = g.key === "staged";
      const hid = `head-${g.key}`;
      return h_flex().id(`change-head-${g.key}`).h(ROW).flex_none().px(4).gap(6).items_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggleDir(`#${g.key}`, cx)).on_hover(this.hoverTrack(hid))
        .child(svg(`mods/my-files/chevron-${r.open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_semibold().text_color(t.muted).child(g.label))
        .child(this.onHover(hid, staged ? h_flex().gap(2)
            .child(iconButton("stash-staged", "stash", tr("stashStaged"), t, cx => this.stashPush(cx, true), !this.busy))
            .child(this.rowAction(`unstage-all`, "−", tr("unstageAll"), t, cx => this.unstageAll(cx)))
          : h_flex().gap(2)
            .child(iconButton("discard-all", "undo", tr("discardAll"), t, cx => { this.discarding = { all: true }; this.handle.focus(); cx.notify(); }, !this.discardBusy))
            .child(this.rowAction(`stage-all`, "+", tr("stageAll"), t, cx => this.stageAll(cx)))))
        .child(div().px(6).rounded(9).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(g.files.length)));
    }
    const pad = 8 + r.depth * 16;
    if (r.dir) return h_flex().id(`change-dir-${r.key}`).h(ROW).flex_none().pl(pad).pr(8).gap(6).items_center().rounded(4).cursor_pointer()
      .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggleDir(r.key, cx))
      .child(svg(`mods/my-files/chevron-${r.open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
      .child(image(folderIcon(r.last, r.open)).size(16).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(r.label));
    const f = r.f, st = r.st, name = f.path.split("/").pop(), staged = r.sec === "staged";
    const selected = this.open === f.path && (this.openSec ?? this.secOf(f)) === r.sec;
    const hid = `file-${r.sec}-${f.path}`;
    return h_flex().id(`change-${r.sec}-${f.path}`).h(ROW).flex_none().pl(pad + (r.list ? 0 : 18)).pr(8).gap(6).items_center().rounded(4).cursor_pointer()
      .when(selected, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.goSec(f.path, r.sec, cx)).on_hover(this.hoverTrack(hid))
      .child(image(fileIcon(name)).size(16).flex_none())
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().max_w(260).truncate().when(st.status === "D", e => e.line_through()).child(name))
        .when(Boolean(r.list), el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(f.path.split("/").slice(0, -1).join("/")))))
      .when(st.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${st.add}`)))
      .when(st.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${st.del}`)))
      .child(this.onHover(hid, staged ? this.rowAction(`unstage-${f.path}`, "−", tr("unstageFile"), t, cx => this.unstageFile(f.path, cx))
        : h_flex().gap(2)
          .child(iconButton(`discard-${f.path}`, "undo", tr("discardFile"), t,
            cx => { this.discarding = { path: f.path }; this.handle.focus(); cx.notify(); }, !this.discardBusy))
          .child(this.rowAction(`stage-${f.path}`, "+", tr("stageFile"), t, cx => this.stageFile(f.path, cx)))))
      .child(div().w(12).flex_none().text_right().text_size(11).text_color(st.status === "A" || st.status === "U" ? t.ansi2 : st.status === "D" || st.status === "!" ? t.ansi1 : t.blocked).child(st.status));
  }

  listToRow(row) {
    const h = this.listScroll.viewport_size().height, visible = Math.max(1, Math.floor(h / ROW));
    const top = Math.floor(this.listScroll.offset().y / ROW), n = this.listCount ?? this.files.length;
    row = Math.max(0, Math.min(n - 1, row));
    if (row > top) this.listScroll.scroll_to_item(Math.min(n - 1, row + visible - 1));
    else if (row < top) this.listScroll.scroll_to_item(row);
  }

  listBar(t) {
    const vp = this.listScroll.viewport_size(), cs = this.listScroll.content_size(), off = this.listScroll.offset().y;
    const page = Math.max(1, Math.floor(vp.height / ROW) - 1);
    return [this.listBars.bar("changes-vbar", "y", t, {
      length: vp.height, view: vp.height, content: cs.height, offset: off,
      onTo: y => this.listToRow(Math.round((y - 6) / ROW)),
      onPage: dir => this.listToRow(Math.floor(off / ROW) + dir * page),
    })].filter(Boolean);
  }

  // The commit box. Its placeholder is fixed when made, so it is made again when the language changes.
  makeInput(value) {
    this.input?.release();
    this.inputLang = lang();
    this.input = InputState.new({ placeholder: tr("commitMessage"), value });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
  }

  // The diff of this.rows (the open file, or a stash's file in the Stashes modal).
  diffArea(t, size) {
    if (this.diffX > this.diffMaxX(size)) this.diffX = this.diffMaxX(size);
    return div().id("changes-diff-area").flex_1().min_h(0).relative().overflow_hidden().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .on_size_change((s, cx) => {
          const zoom = settings().zoom || 1, w = s.width / zoom, h = s.height / zoom;
          if (w !== this.diffW || h !== this.diffH) { this.diffW = w; this.diffH = h; cx.notify(); }
        })
        // Sideways wheel (trackpad, or Shift + wheel) moves the diff horizontally, as in the Files editor.
        .on_scroll_wheel((e, cx) => {
          const dx = e.modifiers?.shift && !e.delta.x ? e.delta.y : e.delta.x;
          if (dx && this.diffMaxX(size) > 0) { const before = this.diffX; this.setDiffX(this.diffX - dx, size); if (this.diffX !== before) { this.diffBars.poke(); cx.notify(); } }
        })
        .on_mouse_move((e, cx) => { if (this.diffBars.mouseMove(e)) cx.notify(); })
        .on_mouse_up("left", (_e, cx) => { if (this.diffBars.mouseUp()) cx.notify(); })
        .child(div().size_full().overflow_hidden()
          .child(div().ml(-this.diffX).w(Math.max(this.diffW, this.diffWidth(size))).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).track_scroll(this.diffScroll).size_full())))
        .children(this.diffBarsView(t, size));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size, add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    const syncing = this.root ? this.syncAction() : null;
    if (this.edit && this.edit.path !== this.open && !this.edit.dirty) { this.edit.ed.release(); this.edit = null; }
    const bare = props()?.bare === true;
    const listRows = this.tree().rows; this.listCount = listRows.length;
    return v_flex().id("changes").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(settings().font_size ?? 13)
      // Mouse buttons are swapped on purpose: back opens the next file, forward the previous one.
      .on_mouse_down("back", (_e, cx) => { cx.stop_propagation(); this.goForward(cx); })
      .on_mouse_down("forward", (_e, cx) => { cx.stop_propagation(); this.goBack(cx); })
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (this.droppingStash && e.key === "escape") { this.droppingStash = null; cx.stop_propagation(); cx.notify(); return; }
        if (this.droppingStash && e.key === "enter") { this.stashDrop(this.droppingStash, cx); cx.stop_propagation(); return; }
        if (this.showStashes && e.key === "escape") { this.toggleStashes(cx); cx.stop_propagation(); return; }
        if (this.discarding && e.key === "escape") { this.discarding = null; cx.stop_propagation(); cx.notify(); return; }
        if (this.discarding && e.key === "enter") { this.discardAll(cx); cx.stop_propagation(); return; }
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(this.files.length > 1 || (this.files.length === 1 && !this.open), el => {
          const at = this.tree().order.findIndex(o => o.f.path === this.open);
          const canBack = at !== 0, canFwd = at < 0 || at < this.files.length - 1;
          return el.child(h_flex().gap(2)
            .child(iconButton("changes-back", "arrow-left", tr("prevFile"), t, cx => this.goBack(cx), canBack))
            .child(iconButton("changes-forward", "arrow-right", tr("nextFile"), t, cx => this.goForward(cx), canFwd)));
        })
        .child((bare ? div().font_medium() : div().font_semibold()).child(tr("changes")))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(tr("nFiles", { n: this.files.length })))
        .child(iconButton("changes-view", this.asTree() ? "list" : "list-tree", this.asTree() ? tr("viewAsList") : tr("viewAsTree"), t,
          cx => { setShared("changes.view", this.asTree() ? "list" : "tree"); cx.notify(); }))
        // Shows / hides the Stashes section (where stashing is done).
        .when(Boolean(this.root), el => el.child(iconButton("changes-stashes", "stash", tr(this.showStashes ? "hideStashes" : "showStashes"), t,
          cx => this.toggleStashes(cx)).when(Boolean(this.showStashes), e => e.bg(t.selected).text_color(t.foreground))))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      // List and diff are split by a draggable divider, like Spaces / Agents in the sidebar.
      .child(v_flex().id("changes-split").flex_1().min_h(0)
        .on_size_change((s, cx) => { const h = s.height / (settings().zoom || 1); if (h !== this.splitH) { this.splitH = h; cx.notify(); } })
        .on_window_mouse_move((e, cx) => this.splitMove(e, cx))
        .on_window_mouse_up("left", (_e, cx) => this.splitEnd(cx))
        .child(div().flex_none().h(this.listHeight()).relative()
        .on_mouse_move((e, cx) => { if (this.listBars.mouseMove(e)) cx.notify(); })
        .on_mouse_up("left", (_e, cx) => { if (this.listBars.mouseUp()) cx.notify(); })
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.listScroll).p(6).children(listRows.map(r => this.listRow(r, t))).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? tr("loadingChanges") : this.root ? tr("noChanges") : tr("noFolder"))))))
        .children(this.listBar(t)))
        .child(this.splitHandle(t))
        .child(v_flex().flex_1().min_h(0).overflow_hidden()
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(tr("changesLimited"))))
      .when(Boolean(this.open) && !this.on, el => el.child(h_flex().flex_none().h(30).px(12).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().min_w(0).truncate().text_color(t.dim).child(this.open ?? ""))
        .when(Boolean(this.edit?.dirty), el => el.child(div().flex_none().size(7).rounded_full().bg(t.foreground)))
        .child(div().flex_1())
        .when(Boolean(this.edit?.dirty), el => el.child(div().id("changes-save").px(8).py(1).rounded(6).cursor_pointer().bg(t.hover)
          .on_click((_e, cx) => { this.saveEdit(cx); }).child(this.edit?.saving ? tr("saving") : tr("save"))))
        .when(this.openSec === "staged", el => el.child(div().px(8).py(1).text_color(t.dim).child(tr("stagedReadOnly"))))
        .when(this.openSec !== "staged", el => el.child(div().id("changes-edit").px(8).py(1).rounded(6).cursor_pointer().hover(s => s.bg(t.hover)).text_color(t.muted)
          .on_click((_e, cx) => { this.hunks = !this.hunks; if (this.hunks) this.closeEdit(); else this.startEdit(cx); cx.notify(); })
          .child(this.hunks ? tr("fullFile") : tr("changesOnly"))))))
      .when(Boolean(this.edit) && this.edit?.path === this.open, el => el.child(v_flex().flex_1().min_h(0).relative()
        .child(this.merge
          ? this.merge.render(t, { font_family: settings().font_family ?? "JetBrains Mono", font_size: size }, this.editColors())
          : this.edit.ed.render(t, { font_family: settings().font_family ?? "JetBrains Mono", font_size: size }, this.editColors(), new Set(), { onSave: cx => this.saveEdit(cx) }))
        // A file with conflict markers: VS Code's "Resolve in Merge Editor".
        .when(!this.merge && Boolean(this.edit?.conflicted && this.edit.ed.conflicts?.length), el =>
          el.child(resolveButton("changes-merge", t, cx => this.openMerge(cx))))))
      // The merge editor opened from "Changes only" takes the diff's place.
      .when(Boolean(this.merge) && !(this.edit && this.edit.path === this.open), el => el.child(v_flex().flex_1().min_h(0).relative()
        .child(this.merge.render(t, { font_family: settings().font_family ?? "JetBrains Mono", font_size: size }, this.editColors()))))
      .when(!this.merge && !(this.edit && this.edit.path === this.open) && !this.showStashes, el => el.child(this.diffArea(t, size)
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child(tr("selectFile"))))))))
      // Errors (commit, sync…): the commands they suggest on a highlighted background, copied with a click.
      .when(Boolean(this.note), (e) => e.child(this.noteView(t)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
          .child(div().flex_none().child(this.generating
            ? iconButton("commit-generate-stop", "stop", tr("stopGenerating"), t, cx => this.stopGenerate(cx))
            : iconButton("commit-generate", "sparkles", tr("generateMessage"), t, cx => this.generateMessage(cx), Boolean(this.root && this.files.length && !this.busy)))))
        .child(syncing
          ? div().id("sync").h(32).px(14).flex().items_center().rounded(8).bg(t.accent).text_color("#ffffff").text_size(12).tooltip(syncing.tip)
            .when(this.busy, e => e.opacity(0.6)).when(!this.busy, e => e.cursor_pointer().hover(s => s.opacity(0.88)).on_click((_e, cx) => this.syncChanges(cx)))
            .child(this.busy ? syncing.busy : syncing.label)
          : div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.accent : t.raised).text_color(enabled ? "#ffffff" : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer().hover(s => s.opacity(0.88))).on_click((_e, cx) => this.commit(cx)).child(this.busy ? tr("committing") : tr("commit"))))
      // "Changes only" with conflict markers: drawn here, outside the diff area, whose monospace font it
      // would inherit; 67 = above the commit bar (53) + the same 14 as in the full-file editor.
      .when(Boolean(!this.merge && this.open && this.conflictDisk?.path === this.open && !(this.edit && this.edit.path === this.open)), el =>
        el.child(resolveButton("changes-merge-diff", t, cx => this.openMerge(cx), 67)))
      .when(Boolean(this.edit?.conflict) && this.edit?.path === this.open, el => el.child(conflictBanner("changes-conflict", t, this.open.split("/").pop(), {
        busy: this.edit.saving, overwrite: cx => this.saveEdit(cx, true), discard: cx => this.reloadEdit(cx),
        dismiss: cx => { this.edit.conflict = false; cx.notify(); }, bottom: 64 })))
      .when(Boolean(this.discarding), el => el.child(this.discardView(t)))
      .when(Boolean(this.showStashes), el => el.child(this.stashModal(t, size)))
      .when(Boolean(this.droppingStash), el => el.child(this.dropStashView(t)));
  }
}
