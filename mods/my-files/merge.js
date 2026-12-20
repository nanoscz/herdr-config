// Git merge conflicts, like VS Code (shared by Files and Changes, copied to my-changes):
// - inlineConflicts: colors each <<<<<<< / ======= / >>>>>>> block in the code editor and puts
//   "Accept Current Change | Accept Incoming Change | Accept Both Changes" above it.
// - MergeEditor: VS Code's merge editor — Incoming and Current side by side, the Result under them,
//   per-conflict Accept / Accept Combination / Ignore, and Complete Merge (saves the file, then git add).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, writeTextFile, notify } from "herdr";
import { CodeEditor } from "./editor.js";
import { iconButton, dialogButton, confirmDialog } from "./ui.js";
import { tr } from "./i18n.js";

// VS Code's merge colors (translucent, so they work on any theme).
export const MERGE = {
  currentHead: "#40c8ae80", current: "#40c8ae33", currentStrong: "#40c8ae55",
  incomingHead: "#40a6ff80", incoming: "#40a6ff33", incomingStrong: "#40a6ff55",
  base: "#60606066", unresolved: "#ffcc0026", resolved: "#60606040",
};

const isSep = l => /^={7}\s*$/.test(l);

/** The conflict blocks of a text: [{ start, base, sep, end, current, baseLines, incoming, currentLabel, incomingLabel }]. */
export function parseConflicts(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("<<<<<<<")) continue;
    let base = -1, sep = -1, end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.startsWith("<<<<<<<")) break;
      if (sep < 0 && base < 0 && l.startsWith("|||||||")) base = j;
      else if (sep < 0 && isSep(l)) sep = j;
      else if (sep >= 0 && l.startsWith(">>>>>>>")) { end = j; break; }
    }
    if (sep < 0 || end < 0) continue;
    out.push({
      start: i, base, sep, end,
      current: lines.slice(i + 1, base >= 0 ? base : sep),
      baseLines: base >= 0 ? lines.slice(base + 1, sep) : null,
      incoming: lines.slice(sep + 1, end),
      currentLabel: lines[i].slice(7).trim(), incomingLabel: lines[end].slice(7).trim(),
    });
    i = end;
  }
  return out;
}

/**
 * Each conflict's common-ancestor text, matched by where its Current side sits in `ours` (git's
 * stage 2). `merged` is `git merge-file --diff3` of the three stages: it may split or join conflicts
 * differently from git merge, so its pieces are gathered by position. Null when the buffer's text
 * outside and inside the conflicts no longer matches `ours` (edited by hand).
 */
export function basesByPosition(lines, ours, merged) {
  const pieces = []; // { a, b: range in ours, base: lines }
  let o = 0;
  for (let i = 0; i < merged.length; i++) {
    if (!merged[i].startsWith("<<<<<<<")) { pieces.push({ a: o, b: o + 1, base: [merged[i]] }); o++; continue; }
    const cur = [];
    let base = null, mode = "cur", j = i + 1;
    for (; j < merged.length; j++) {
      const l = merged[j];
      if (mode === "cur" && l.startsWith("|||||||")) { mode = "base"; base = []; }
      else if (mode !== "inc" && isSep(l)) mode = "inc";
      else if (mode === "inc" && l.startsWith(">>>>>>>")) break;
      else if (mode === "cur") cur.push(l);
      else if (mode === "base") base.push(l);
    }
    if (j >= merged.length || !base) return null;
    pieces.push({ a: o, b: o + cur.length, base });
    o += cur.length; i = j;
  }
  const out = [];
  o = 0;
  let i = 0;
  for (const c of parseConflicts(lines)) {
    for (; i < c.start; i++, o++) if (lines[i] !== ours[o]) return null;
    const a = o, b = o + c.current.length;
    if (c.current.some((l, k) => l !== ours[a + k])) return null;
    const inside = pieces.filter(p => p.a >= a && p.b <= b && (p.b > p.a || p.a <= b));
    if (pieces.some(p => p.a < b && p.b > a && !inside.includes(p))) return null; // a piece straddles the edge
    out.push(inside.flatMap(p => p.base));
    o = b; i = c.end + 1;
  }
  return out;
}

export const hasConflictMarkers = text => /^<{7}/m.test(text) && /^>{7}/m.test(text);

/**
 * The editor's `blocks` for its conflicts (sets `ed.conflicts`). A read-only editor gets the colors only.
 */
export function inlineConflicts(ed) {
  return lines => {
    const list = ed.conflicts = parseConflicts(lines), blocks = [];
    list.forEach(c => {
      const take = pick => () => ed.replaceLines(c.start, c.end + 1, pick);
      blocks.push({ start: c.start, end: c.start + 1, bg: MERGE.currentHead, lens: ed.readonly ? null : [
        { label: tr("acceptCurrentChange"), run: take(c.current) },
        { label: tr("acceptIncomingChange"), run: take(c.incoming) },
        { label: tr("acceptBothChanges"), run: take([...c.current, ...c.incoming]) },
      ] });
      blocks.push({ start: c.start + 1, end: c.base >= 0 ? c.base : c.sep, bg: MERGE.current });
      if (c.base >= 0) blocks.push({ start: c.base, end: c.sep, bg: MERGE.base });
      blocks.push({ start: c.sep + 1, end: c.end, bg: MERGE.incoming });
      blocks.push({ start: c.end, end: c.end + 1, bg: MERGE.incomingHead });
    });
    return blocks;
  };
}

export class MergeEditor {
  /**
   * `text`: the file with its conflict markers (the open buffer). `expected`: what is on disk now
   * (the save refuses if it changed). `onDone(text, cx)` after Complete Merge; `onClose(cx)` to leave.
   */
  constructor({ path, root, on, text, ext, expected, onDone, onClose }, cx) {
    Object.assign(this, { path, root, on, ext, expected, onDone, onClose });
    this.crlf = /\r\n/.test(text);
    this.lines = text.replace(/\r\n?/g, "\n").split("\n");
    this.conflicts = parseConflicts(this.lines).map(c => ({ ...c, accepted: [], handled: false }));
    const pane = side => {
      const { text, ranges } = this.assemble(c => c[side]);
      const ed = new CodeEditor(text, { readonly: true, ext }, cx);
      ed.ranges = ranges; ed.blocks = () => this.sideBlocks(side, ed.ranges);
      return ed;
    };
    this.inc = pane("incoming"); this.cur = pane("current");
    this.res = new CodeEditor("", { readonly: true, ext }, cx);
    this.res.blocks = () => this.resultBlocks();
    this.update();
    this.loadBases(cx);
  }

  release() { this.released = true; for (const ed of [this.inc, this.cur, this.res]) ed?.release(); }

  // The text with each conflict replaced by pick(conflict), and where each one landed.
  assemble(pick) {
    const out = [], ranges = [];
    let i = 0;
    for (const c of this.conflicts) {
      out.push(...this.lines.slice(i, c.start));
      const start = out.length;
      out.push(...pick(c));
      ranges.push([start, out.length]);
      i = c.end + 1;
    }
    out.push(...this.lines.slice(i));
    return { text: out.join("\n"), ranges };
  }

  // A conflict in the Result: its accepted sides in order; with none, the common ancestor's text
  // (VS Code's "No Changes Accepted"), or nothing when it isn't known.
  resolution(c) {
    if (!c.accepted.length) return c.baseLines ?? [];
    return c.accepted.flatMap(side => c[side]);
  }

  remaining() { return this.conflicts.filter(c => !c.handled).length; }

  // Rebuilds the Result and redraws the three panes' blocks.
  update() {
    const { text, ranges } = this.assemble(c => this.resolution(c));
    this.res.ranges = ranges;
    this.res.setValue(text);
    this.inc.redecorate(); this.cur.redecorate(); this.res.redecorate();
  }

  accept(c, sides) { c.accepted = sides; c.handled = true; this.update(); }
  toggle(c, side, on) {
    const rest = c.accepted.filter(s => s !== side);
    this.accept(c, on ? [...rest, side] : rest);
  }
  acceptAll(side) { for (const c of this.conflicts) { c.accepted = [side]; c.handled = true; } this.update(); }
  resetAll() { for (const c of this.conflicts) { c.accepted = []; c.handled = false; } this.update(); }
  reset(c) { c.accepted = []; c.handled = false; this.update(); }

  sideBlocks(side, ranges) {
    const mine = side === "current";
    return this.conflicts.map((c, k) => {
      const [start, end] = ranges[k], taken = c.accepted.includes(side);
      const lens = taken
        ? [{ label: tr("mergeAccepted"), color: mine ? "#40c8ae" : "#40a6ff" }, { label: tr("mergeUndo"), run: () => this.toggle(c, side, false) }]
        : [{ label: tr(mine ? "mergeAcceptCurrent" : "mergeAcceptIncoming"), run: () => this.toggle(c, side, true) },
           { label: tr("mergeAcceptCombination"), run: () => this.accept(c, mine ? ["current", "incoming"] : ["incoming", "current"]) },
           { label: tr("mergeIgnore"), run: () => this.accept(c, c.accepted.filter(s => s !== side)) }];
      return { start, end, lens, bg: taken ? (mine ? MERGE.currentStrong : MERGE.incomingStrong) : (mine ? MERGE.current : MERGE.incoming) };
    });
  }

  resultBlocks() {
    const name = { current: tr("mergeCurrent"), incoming: tr("mergeIncoming") };
    return this.conflicts.map((c, k) => {
      const [start, end] = this.res.ranges[k];
      // Nothing accepted and no common ancestor (the file is no longer unmerged in git): say why it's empty.
      const label = c.accepted.length ? c.accepted.map(s => name[s]).join(" + ") : tr(c.baseLines ? "mergeNoChanges" : "mergeNoBase");
      return { start, end, bg: c.handled ? MERGE.resolved : MERGE.unresolved,
        lens: [{ label: c.handled ? label : `⚠ ${label}`, color: c.handled ? null : "#e5c07b" },
          ...(c.handled ? [{ label: tr("mergeReset"), run: () => this.reset(c) }] : [])] };
    });
  }

  // The common ancestor of each conflict, for "No Changes Accepted": from the markers when they
  // carry it (diff3), else from git's three stages merged again with --diff3.
  async loadBases(cx) {
    if (this.conflicts.every(c => c.baseLines)) return;
    const { root, on, path } = this, tmps = [];
    try {
      const stages = await Promise.all([1, 2, 3].map(n => exec("git", ["show", `:${n}:./${path}`], { cwd: root, on })));
      if (stages.some(r => r.code !== 0)) return; // not an unmerged file (or an add/add without base)
      for (const r of stages) {
        const tmp = (await exec("mktemp", [], { on })).stdout.trim();
        tmps.push(tmp);
        await writeTextFile(tmp, r.stdout, "");
      }
      const [base, ours, theirs] = tmps;
      const r = await exec("git", ["merge-file", "-p", "--diff3", ours, base, theirs], { cwd: root, on });
      const split = text => text.replace(/\r\n?/g, "\n").split("\n");
      const bases = basesByPosition(this.lines, split(stages[1].stdout), split(r.stdout));
      if (!bases) return; // the buffer no longer lines up with git's versions
      bases.forEach((b, k) => { this.conflicts[k].baseLines ??= b; });
      this.update(); cx.notify();
    } catch {}
    finally { if (tmps.length) exec("rm", ["-f", ...tmps], { on }).catch(() => null); }
  }

  // Puts conflict `k` near the top of the three panes (its links row, with two lines above it).
  // scroll_to_item(…, "top") only scrolls as far as needed, which leaves a row going down at the
  // bottom edge: aim at the row a screen further down instead (as CodeEditor.scrollToRow does).
  reveal(k) {
    for (const ed of [this.inc, this.cur, this.res]) {
      const r = ed.ranges?.[k];
      if (!r) continue;
      const view = ed.layout(), count = view ? view.rows.length : ed.lines.length;
      ed.cursor = { line: Math.min(r[0], ed.lines.length - 1), col: 0 };
      const row = Math.max(0, ed.viewIndex(r[0]) - 3); // links row - 2 lines of context
      if (!ed.viewH) { ed.scroll.scroll_to_item(row, "center"); continue; }
      const visible = Math.max(1, Math.floor(ed.viewH / (ed.lh || 19)));
      ed.scroll.scroll_to_item(Math.min(count - 1, row + visible - 1), "top");
    }
  }

  // reveal(k) once the panes have been drawn and measured (they open scrolled to the top).
  revealSoon(k, cx) {
    cx.spawn(async cx => {
      for (let i = 0; i < 20 && ![this.inc, this.cur, this.res].every(ed => ed.viewH && ed.lh); i++) await cx.sleep(30);
      if (this.released) return;
      this.reveal(k); cx.notify();
    });
  }

  complete(cx) {
    if (this.remaining() && !this.confirming) { this.confirming = true; cx.notify(); return; }
    this.confirming = false;
    if (this.busy) return;
    const text = this.crlf ? this.res.lines.join("\r\n") : this.res.lines.join("\n");
    const abs = `${this.root.endsWith("/") ? this.root : this.root + "/"}${this.path}`;
    this.busy = true; cx.notify();
    cx.spawn(async cx => {
      try {
        await writeTextFile(abs, text, this.expected);
        const r = await exec("git", ["add", "--", this.path], { cwd: this.root, on: this.on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        this.onDone?.(text, cx);
      } catch (e) {
        notify({ title: tr("mergeFailed"), body: `${this.path}: ${String(e?.message ?? e)}` });
      } finally { this.busy = false; cx.notify(); }
    });
  }

  render(t, font, colors) {
    const opts = { onSave: () => {} };
    const head = (id, title, sub, extra) => h_flex().h(28).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(div().flex_none().text_color(t.foreground).child(title))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(sub ?? ""))
      .children(extra);
    const side = (id, title, sub, ed, which) => v_flex().id(id).flex_1().h_full().min_w(0).min_h(0)
      .child(head(id, title, sub, [iconButton(`${id}-all`, "mods/workspace-chrome/check.svg",
        tr(which === "current" ? "mergeAcceptAllCurrent" : "mergeAcceptAllIncoming"), t, cx => { this.acceptAll(which); cx.notify(); })]))
      .child(ed.render(t, font, colors, new Set(), opts));
    const first = this.conflicts[0], left = this.remaining();
    return div().id("merge").relative().flex_1().min_h(0).bg(t.background)
      .child(v_flex().size_full()
        // h_flex centers its children: the panes stretch to its full height.
        .child(h_flex().flex_1().min_h(0).items_stretch()
          .child(side("merge-incoming", tr("mergeIncoming"), first?.incomingLabel, this.inc, "incoming"))
          .child(div().w(1).h_full().flex_none().bg(t.border))
          .child(side("merge-current", tr("mergeCurrent"), first?.currentLabel, this.cur, "current")))
        .child(v_flex().id("merge-result").flex_1().min_h(0).border_t(1).border_color(t.border)
          .child(head("merge-result", tr("mergeResult"), this.path, [
            div().flex_none().text_color(left ? "#e5c07b" : t.dim).child(left ? tr("mergeRemaining", { n: left }) : tr("mergeNoneRemaining")),
            iconButton("merge-reset", "undo", tr("mergeResetAll"), t, cx => { this.resetAll(); cx.notify(); }),
            iconButton("merge-close", "mods/workspace-chrome/x.svg", tr("mergeClose"), t, cx => this.onClose?.(cx)),
          ]))
          .child(this.res.render(t, font, colors, new Set(), opts))))
      .child(div().absolute().right(18).bottom(14)
        .child(dialogButton("merge-complete", this.busy ? tr("saving") : tr("mergeComplete"), true, t, cx => this.complete(cx), this.busy)))
      .when(Boolean(this.confirming), el => el.child(confirmDialog("merge-confirm", t, {
        title: tr("mergeUnresolvedTitle"), lines: [tr("mergeUnresolvedBody", { n: left })],
        cancel: cx => { this.confirming = false; cx.notify(); },
        confirm: cx => { this.confirming = true; this.complete(cx); this.confirming = false; },
        confirmLabel: tr("mergeCompleteAnyway"),
      })));
  }
}

/**
 * The floating "Resolve in Merge Editor" button for an editor with conflicts. Put it where no code
 * font is set (it would inherit the monospace font and size).
 */
export function resolveButton(id, t, open, bottom = 14) {
  return div().absolute().right(18).bottom(bottom).child(dialogButton(id, tr("resolveInMergeEditor"), false, t, open));
}
