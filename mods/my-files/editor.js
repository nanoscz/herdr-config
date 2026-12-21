// A small code editor that draws with highlight.js (One Dark Pro colors) instead of Herdr's highlighter.
// Plain object driven by the Files view: it owns the text, cursor, selection, undo and scroll.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { settings } from "herdr";
import { AutoBars, BAR } from "./scrollbar.js";
import { highlightFile } from "./highlight.js";

const TAB = 2;
// Above this size, highlight only the chunks of lines on screen (Herdr interrupts slow renders).
const BIG = 12000, CHUNK = 120;
const LINK = "#4daafc"; // VS Code's link blue (Cmd+hover)
// Splits a line's runs so columns [a, b) of the hovered link come out as their own, marked runs.
function linkRuns(runs, link) {
  if (!link) return runs;
  const out = [];
  let at = 0;
  for (const [x, col] of runs) {
    const end = at + x.length, s = Math.max(at, link.a), e = Math.min(end, link.b);
    if (s >= e) out.push([x, col]);
    else {
      if (s > at) out.push([x.slice(0, s - at), col]);
      out.push([x.slice(s - at, e - at), col, true]);
      if (e < end) out.push([x.slice(e - at), col]);
    }
    at = end;
  }
  return out;
}
const isWord = c => /[A-Za-z0-9_$\u00C0-\uFFFF]/.test(c ?? "");
// Visual column of `col` in `line` (tabs drawn as TAB spaces, as highlight.js does).
const vcol = (line, col) => { let v = 0; for (let i = 0; i < col && i < line.length; i++) v += line[i] === "\t" ? TAB : 1; return v; };
const colAt = (line, v) => { let x = 0; for (let i = 0; i < line.length; i++) { const w = line[i] === "\t" ? TAB : 1; if (x + w / 2 > v) return i; x += w; } return line.length; };
const cmp = (a, b) => a.line - b.line || a.col - b.col;


export class CodeEditor {
  constructor(text, { readonly = false, onChange, ext = "js", decorate = null, hunkActions = null } = {}, cx) {
    // hunkActions: [{ icon, tip, run(hunk, cx) }] drawn beside the diff block under the mouse or cursor.
    this.hunkActions = hunkActions; this.hoverV = -1;
    this.ext = ext;
    // decorate(lines) → { added: Set<line>, removed: Map<line, runs[][]> } draws a diff around the text:
    // added lines green, removed lines (read-only, before `line`) red. Recomputed after each change.
    this.decorate = decorate; this.deco = null; this.decoVersion = -1; this.version = 0; this.view = null;
    // blocks(lines) → [{ start, end, bg, lens }] (set after construction): lines [start, end) get `bg`,
    // and a block with `lens` ([{ label, run(cx)?, tip? }]) gets a row of links above `start`
    // (merge conflicts: Accept Current / Incoming…). Recomputed after each change, or on redecorate().
    this.blocks = null; this.blockList = null; this.blockVersion = -1;
    this.lines = text.replace(/\r\n?/g, "\n").split("\n");
    this.crlf = /\r\n/.test(text);
    this.readonly = readonly;
    this.onChange = onChange;
    this.cursor = { line: 0, col: 0 }; this.anchor = null; this.goal = null;
    this.undo = []; this.redo = []; this.lastKind = null; this.lastAt = 0;
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    // Horizontal scroll is ours: the text moves by xoff while the line numbers stay put.
    this.xoff = 0; this.viewW = 0; this.viewH = 0; this.maxX = 0; this.bars = new AutoBars(); this.released = false;
    this.charW = null; this.rows = null; this.rowsKey = null; this.dragging = false; this.chunks = new Map(); this.stats = null;
    // The list scrolls itself with the wheel without telling us: follow it to show and move the
    // bars, and to fade them out once nothing happens.
    try {
      cx.spawn(async cx => {
        while (!this.released) {
          await cx.sleep(50);
          if (this.released) break;
          if (this.bars.tick({ x: this.xoff, y: this.scroll.offset().y })) cx.notify();
        }
      });
    } catch {}
  }

  release() { if (this.released) return; this.released = true; this.focus.release(); this.scroll.release(); }
  value() { const t = this.lines.join("\n"); return this.crlf ? t.replace(/\n/g, "\r\n") : t; }
  setValue(text) { this.lines = text.replace(/\r\n?/g, "\n").split("\n"); this.clamp(); this.rows = null; this.chunks.clear(); this.stats = null; this.version++; this.view = null; }

  // ---------- selection helpers
  clamp() {
    const c = this.cursor; c.line = Math.max(0, Math.min(c.line, this.lines.length - 1)); c.col = Math.max(0, Math.min(c.col, this.lines[c.line].length));
  }
  range() {
    if (!this.anchor || cmp(this.anchor, this.cursor) === 0) return null;
    return cmp(this.anchor, this.cursor) < 0 ? [this.anchor, this.cursor] : [this.cursor, this.anchor];
  }
  selectedText() {
    const r = this.range(); if (!r) return "";
    const [a, b] = r;
    if (a.line === b.line) return this.lines[a.line].slice(a.col, b.col);
    return [this.lines[a.line].slice(a.col), ...this.lines.slice(a.line + 1, b.line), this.lines[b.line].slice(0, b.col)].join("\n");
  }

  // ---------- editing
  snapshot(kind) {
    const now = Date.now();
    if (kind !== this.lastKind || now - this.lastAt > 1000 || kind === "other") {
      this.undo.push({ lines: this.lines.slice(), cursor: { ...this.cursor } });
      if (this.undo.length > 500) this.undo.shift();
    }
    this.redo = []; this.lastKind = kind; this.lastAt = now;
  }
  /** Recomputes the diff and the blocks on the next draw (their inputs changed outside the text). */
  redecorate() { this.decoVersion = -1; this.blockVersion = -1; this.view = null; }
  changed() { this.rows = null; this.chunks.clear(); this.stats = null; this.goal = null; this.version++; this.view = null; this.onChange?.(); }
  // Display rows: buffer lines, plus the removed lines of the diff between them.
  layout() {
    if (this.decorate && this.decoVersion !== this.version) { this.deco = this.decorate(this.lines); this.decoVersion = this.version; this.view = null; }
    if (this.blocks && this.blockVersion !== this.version) { this.blockList = this.blocks(this.lines); this.blockVersion = this.version; this.view = null; }
    if (!this.deco && !this.blockList?.length) return null;
    if (!this.view) {
      const view = [], toView = [], removed = this.deco?.removed ?? new Map(), added = this.deco?.added ?? new Set();
      const lensAt = new Map(), lineBg = new Map(), lenses = [];
      for (const b of this.blockList ?? []) {
        if (b.lens) lensAt.set(b.start, [...(lensAt.get(b.start) ?? []), b]);
        if (b.bg) for (let i = b.start; i < b.end; i++) lineBg.set(i, b.bg);
      }
      for (let i = 0; i <= this.lines.length; i++) {
        for (const runs of removed.get(i) ?? []) view.push({ runs });
        for (const block of lensAt.get(i) ?? []) { lenses.push(view.length); view.push({ lens: block }); }
        if (i < this.lines.length) { toView[i] = view.length; view.push({ line: i }); }
      }
      // Blocks of consecutive changed rows, with their line ranges in the old text and in the buffer.
      const hunks = []; let cur = null, oi = 0, nj = 0;
      view.forEach((r, v) => {
        if (r.lens) return; // a block's links are not part of the diff
        const changed = r.line === undefined || added.has(r.line);
        if (changed) cur ??= { v0: v, oldStart: oi, newStart: nj };
        else if (cur) { hunks.push({ ...cur, v1: v, oldEnd: oi, newEnd: nj }); cur = null; }
        if (r.line === undefined) oi++;
        else { if (!added.has(r.line)) oi++; nj++; }
      });
      if (cur) hunks.push({ ...cur, v1: view.length, oldEnd: oi, newEnd: nj });
      this.view = { rows: view, toView, hunks, lenses, lineBg };
    }
    return this.view;
  }
  /** Replaces buffer lines [start, end) with `lines` (one undo step). */
  replaceLines(start, end, lines) {
    if (this.readonly) return;
    this.snapshot("other");
    const next = this.lines.slice(0, start).concat(lines, this.lines.slice(end));
    this.lines = next.length ? next : [""];
    this.anchor = null; this.cursor = { line: Math.min(start, this.lines.length - 1), col: 0 };
    this.changed();
  }
  viewIndex(line) { return this.view ? this.view.toView[line] ?? line : line; }
  // Size and longest line, kept until the text changes.
  measure() {
    if (!this.stats) { let size = 0, longest = 0; for (const l of this.lines) { size += l.length + 1; if (l.length > longest) longest = l.length; } this.stats = { size, longest }; }
    return this.stats;
  }
  rowAt(i, colors, fns) {
    if (this.rows) return this.rows[i];
    const c = Math.floor(i / CHUNK);
    let chunk = this.chunks.get(c);
    if (!chunk) {
      const part = this.lines.slice(c * CHUNK, (c + 1) * CHUNK);
      chunk = highlightFile(part.join("\n"), this.ext, colors, fns) ?? part.map(l => [[l, colors.text]]);
      this.chunks.set(c, chunk);
    }
    return chunk[i - c * CHUNK];
  }
  deleteRange() {
    const r = this.range(); if (!r) return false;
    const [a, b] = r;
    this.lines.splice(a.line, b.line - a.line + 1, this.lines[a.line].slice(0, a.col) + this.lines[b.line].slice(b.col));
    this.cursor = { ...a }; this.anchor = null; return true;
  }
  insert(text, kind = "type") {
    if (this.readonly) return;
    this.snapshot(kind);
    this.deleteRange();
    const parts = text.replace(/\r\n?/g, "\n").split("\n");
    const { line, col } = this.cursor, cur = this.lines[line];
    const head = cur.slice(0, col), tail = cur.slice(col);
    if (parts.length === 1) { this.lines[line] = head + parts[0] + tail; this.cursor.col = col + parts[0].length; }
    else {
      const last = parts[parts.length - 1];
      this.lines.splice(line, 1, head + parts[0], ...parts.slice(1, -1), last + tail);
      this.cursor = { line: line + parts.length - 1, col: last.length };
    }
    this.changed();
  }
  newline() {
    if (this.readonly) return;
    const { line, col } = this.cursor, cur = this.lines[line];
    let indent = /^[ \t]*/.exec(cur)[0];
    const before = cur.slice(0, col).trimEnd(), after = cur.slice(col).trimStart();
    if (/[{[(]$/.test(before)) {
      const inner = indent + " ".repeat(TAB);
      if (/^[}\])]/.test(after)) { // between brackets: open a block
        this.insert("\n" + inner + "\n" + indent, "other");
        this.cursor = { line: line + 1, col: inner.length }; return;
      }
      indent = inner;
    }
    this.insert("\n" + indent, "other");
  }
  backspace(word) {
    if (this.readonly) return;
    if (this.range()) { this.snapshot("delete"); this.deleteRange(); return this.changed(); }
    const { line, col } = this.cursor;
    if (col === 0 && line === 0) return;
    this.snapshot("delete");
    if (col === 0) { const prev = this.lines[line - 1]; this.lines.splice(line - 1, 2, prev + this.lines[line]); this.cursor = { line: line - 1, col: prev.length }; }
    else {
      const cur = this.lines[line];
      let from = col - 1;
      if (word) from = this.wordLeft(line, col);
      else if (/^ +$/.test(cur.slice(0, col)) && col % TAB === 0) from = col - TAB; // remove one indent step
      this.lines[line] = cur.slice(0, from) + cur.slice(col); this.cursor.col = from;
    }
    this.changed();
  }
  del(word) {
    if (this.readonly) return;
    if (this.range()) { this.snapshot("delete"); this.deleteRange(); return this.changed(); }
    const { line, col } = this.cursor, cur = this.lines[line];
    if (col === cur.length && line === this.lines.length - 1) return;
    this.snapshot("delete");
    if (col === cur.length) this.lines.splice(line, 2, cur + this.lines[line + 1]);
    else { const to = word ? this.wordRight(line, col) : col + 1; this.lines[line] = cur.slice(0, col) + cur.slice(to); }
    this.changed();
  }
  indent(out) {
    if (this.readonly) return;
    const r = this.range();
    if (!r && !out) return this.insert(" ".repeat(TAB - (vcol(this.lines[this.cursor.line], this.cursor.col) % TAB)), "type");
    this.snapshot("other");
    const [a, b] = r ?? [this.cursor, this.cursor];
    const last = b.col === 0 && b.line > a.line ? b.line - 1 : b.line;
    for (let l = a.line; l <= last; l++) {
      const cur = this.lines[l];
      const delta = out ? -Math.min(TAB, /^ */.exec(cur)[0].length) : TAB;
      this.lines[l] = out ? cur.slice(-delta) : " ".repeat(TAB) + cur;
      for (const p of [this.cursor, this.anchor]) if (p && p.line === l) p.col = Math.max(0, p.col + delta);
    }
    this.changed();
  }
  applyHistory(from, to) {
    const s = from.pop(); if (!s) return;
    to.push({ lines: this.lines.slice(), cursor: { ...this.cursor } });
    this.lines = s.lines; this.cursor = s.cursor; this.anchor = null; this.lastKind = null; this.changed();
  }

  // ---------- movement
  wordLeft(line, col) { const s = this.lines[line]; let i = col; while (i > 0 && !isWord(s[i - 1])) i--; while (i > 0 && isWord(s[i - 1])) i--; return i; }
  wordRight(line, col) { const s = this.lines[line]; let i = col; while (i < s.length && !isWord(s[i])) i++; while (i < s.length && isWord(s[i])) i++; return i; }
  move(fn, select) {
    if (select) { if (!this.anchor) this.anchor = { ...this.cursor }; }
    else if (this.range() && (fn === "left" || fn === "right")) { // collapse selection to its edge
      const [a, b] = this.range(); this.cursor = { ...(fn === "left" ? a : b) }; this.anchor = null; this.goal = null; return;
    } else this.anchor = null;
    const c = this.cursor, L = this.lines;
    const vertical = n => {
      const goal = this.goal ?? vcol(L[c.line], c.col);
      c.line = Math.max(0, Math.min(L.length - 1, c.line + n)); c.col = colAt(L[c.line], goal); this.goal = goal;
    };
    switch (fn) {
      case "left": if (c.col > 0) c.col--; else if (c.line > 0) { c.line--; c.col = L[c.line].length; } this.goal = null; break;
      case "right": if (c.col < L[c.line].length) c.col++; else if (c.line < L.length - 1) { c.line++; c.col = 0; } this.goal = null; break;
      case "wordLeft": if (c.col === 0 && c.line > 0) { c.line--; c.col = L[c.line].length; } else c.col = this.wordLeft(c.line, c.col); this.goal = null; break;
      case "wordRight": if (c.col === L[c.line].length && c.line < L.length - 1) { c.line++; c.col = 0; } else c.col = this.wordRight(c.line, c.col); this.goal = null; break;
      case "up": vertical(-1); break;
      case "down": vertical(1); break;
      case "pageUp": vertical(-this.pageRows()); break;
      case "pageDown": vertical(this.pageRows()); break;
      case "home": { const ind = /^[ \t]*/.exec(L[c.line])[0].length; c.col = c.col === ind ? 0 : ind; this.goal = null; break; }
      case "end": c.col = L[c.line].length; this.goal = null; break;
      case "docStart": c.line = 0; c.col = 0; this.goal = null; break;
      case "docEnd": c.line = L.length - 1; c.col = L[c.line].length; this.goal = null; break;
    }
  }
  pageRows() { const h = this.scroll.viewport_size?.().height || 600; return Math.max(1, Math.floor(h / (this.lh || 19)) - 2); }
  // Keeps the cursor's row on screen ("top" scrolls the least needed to show the row).
  reveal() {
    this.scroll.scroll_to_item(this.viewIndex(this.cursor.line), "top");
    // Horizontally too: keep the caret inside the text area.
    const cw = this.charW || 8, x = vcol(this.lines[this.cursor.line], this.cursor.col) * cw;
    const area = this.viewW - this.gutter - BAR - 8;
    if (area > 0) {
      if (x < this.xoff) this.xoff = Math.max(0, x - cw * 4);
      else if (x > this.xoff + area) this.xoff = Math.min(this.maxX, x - area + cw * 4);
    }
  }
  setX(x) { this.xoff = Math.max(0, Math.min(this.maxX, x)); }
  // Moves the list so its first visible row is `row` ("top" only scrolls as far as needed).
  scrollToRow(row, count) {
    const lh = this.lh || 19, visible = Math.max(1, Math.floor(this.viewH / lh));
    const top = Math.floor(this.scroll.offset().y / lh);
    row = Math.max(0, Math.min(count - 1, row));
    if (row > top) this.scroll.scroll_to_item(Math.min(count - 1, row + visible - 1), "top");
    else if (row < top) this.scroll.scroll_to_item(row, "top");
  }

  // ---------- input
  /** Returns true when the key was used. */
  key(e, cx, save) {
    const m = e.modifiers, cmd = m.platform, sel = m.shift, k = e.key;
    if (cmd && k === "s") { save(cx); return true; }
    if (cmd && k === "a") { this.anchor = { line: 0, col: 0 }; this.cursor = { line: this.lines.length - 1, col: this.lines.at(-1).length }; return true; }
    if (cmd && k === "c") { const t = this.selectedText() || this.lines[this.cursor.line] + "\n"; cx.write_to_clipboard(t); return true; }
    if (cmd && k === "x") {
      if (this.readonly) return true;
      if (!this.range()) { this.anchor = { line: this.cursor.line, col: 0 }; if (this.cursor.line < this.lines.length - 1) this.cursor = { line: this.cursor.line + 1, col: 0 }; else this.cursor.col = this.lines[this.cursor.line].length; }
      cx.write_to_clipboard(this.selectedText()); this.snapshot("other"); this.deleteRange(); this.changed(); return true;
    }
    if (cmd && k === "v") { const t = cx.read_from_clipboard(); if (t) this.insert(t, "other"); return true; }
    if (cmd && k === "z") { sel ? this.applyHistory(this.redo, this.undo) : this.applyHistory(this.undo, this.redo); return true; }
    if (cmd && k === "y") { this.applyHistory(this.redo, this.undo); return true; }
    switch (k) {
      case "left": this.move(cmd ? "home" : m.alt ? "wordLeft" : "left", sel); return true;
      case "right": this.move(cmd ? "end" : m.alt ? "wordRight" : "right", sel); return true;
      case "up": this.move(cmd ? "docStart" : "up", sel); return true;
      case "down": this.move(cmd ? "docEnd" : "down", sel); return true;
      case "home": this.move(cmd ? "docStart" : "home", sel); return true;
      case "end": this.move(cmd ? "docEnd" : "end", sel); return true;
      case "pageup": this.move("pageUp", sel); return true;
      case "pagedown": this.move("pageDown", sel); return true;
      case "escape": if (this.anchor) { this.anchor = null; return true; } return false;
      case "enter": if (!cmd && !m.control) { this.newline(); return true; } return false;
      case "backspace": if (cmd) { this.anchor ??= { line: this.cursor.line, col: 0 }; } this.backspace(m.alt); return true;
      case "delete": this.del(m.alt); return true;
      case "tab": if (!cmd && !m.control) { this.indent(sel); return true; } return false;
    }
    if (!cmd && !m.control && e.key_char) { this.insert(e.key_char); return true; }
    return false;
  }

  pointAt(local) {
    const lh = this.lh || 19, cw = this.charW || 8;
    const y = local.y + this.scroll.offset().y, x = local.x + this.xoff - this.gutter;
    let line;
    if (this.view) { // a click on a removed row lands on the next real line
      const rows = this.view.rows; let v = Math.max(0, Math.min(rows.length - 1, Math.floor(y / lh)));
      while (v < rows.length && rows[v].line === undefined) v++;
      line = v < rows.length ? rows[v].line : this.lines.length - 1;
    } else line = Math.max(0, Math.min(this.lines.length - 1, Math.floor(y / lh)));
    return { line, col: colAt(this.lines[line], Math.max(0, x / cw)) };
  }
  mouseDown(e, cx) {
    this.focus.focus();
    if (!e.local_position) return;
    const p = this.pointAt(e.local_position);
    // Cmd+click on a link (Files: an import), like VS Code's Go to Definition.
    if (e.modifiers?.platform && !e.modifiers?.shift && this.linkAt && this.onLinkClick && e.click_count === 1 && this.linkAt(p)) {
      this.cursor = p; this.anchor = null; this.goal = null; this.link = null; this.onLinkClick(p, cx); cx.notify(); return;
    }
    if (e.click_count === 2) { // select word
      this.anchor = { line: p.line, col: this.wordLeft(p.line, Math.min(p.col + 1, this.lines[p.line].length)) };
      this.cursor = { line: p.line, col: this.wordRight(p.line, p.col) };
    } else if (e.click_count >= 3) {
      this.anchor = { line: p.line, col: 0 }; this.cursor = p.line < this.lines.length - 1 ? { line: p.line + 1, col: 0 } : { line: p.line, col: this.lines[p.line].length };
    } else {
      if (e.modifiers?.shift) this.anchor ??= { ...this.cursor }; else this.anchor = { ...p };
      this.cursor = p; this.dragging = true;
    }
    this.goal = null; cx.notify();
  }
  // While Cmd is held, the link under the pointer (linkAt(p) → { a, b } columns) is underlined.
  hoverLink(e, cx) {
    let next = null;
    if (e.modifiers?.platform && this.linkAt && e.local_position && !this.dragging) {
      const p = this.pointAt(e.local_position), r = this.linkAt(p);
      if (r) next = { line: p.line, a: r.a, b: r.b };
    }
    const cur = this.link;
    if (cur?.line !== next?.line || cur?.a !== next?.a || cur?.b !== next?.b) { this.link = next; cx.notify(); }
  }
  mouseMove(e, cx) {
    this.hoverLink(e, cx);
    if (this.bars.drag) { if (this.bars.mouseMove(e)) cx.notify(); return; }
    if (this.bars.mouseMove(e)) cx.notify();
    if (this.hunkActions && e.local_position) {
      const v = Math.floor((e.local_position.y + this.scroll.offset().y) / (this.lh || 19));
      const h = this.hunkAt(v), before = this.hunkAt(this.hoverV);
      this.hoverV = v;
      if (h !== before) cx.notify();
    }
    if (!this.dragging) return;
    if (e.pressed_button !== "left") { this.dragging = false; return; }
    const p = this.pointAt(e.local_position);
    if (cmp(p, this.cursor) !== 0) { this.cursor = p; cx.notify(); }
  }

  // ---------- drawing
  render(t, font, colors, fns, { onKey, onSave }) {
    const size = font.font_size, lh = this.lh = Math.round(size * 1.44); // 1.8 - 20% (the user's choice)
    const key = JSON.stringify(colors) + [...fns].join(",");
    const { size: textSize, longest } = this.measure();
    if (this.rowsKey !== key) { this.rows = null; this.chunks.clear(); this.rowsKey = key; }
    if (!this.rows && textSize <= BIG) this.rows = highlightFile(this.lines.join("\n"), this.ext, colors, fns) ?? this.lines.map(l => [[l, colors.text]]);
    const view = this.layout();
    const count = view ? view.rows.length : this.lines.length, cw = this.charW ?? size * 0.6;
    const addedBg = colors.added ?? "#2a4a42", removedBg = colors.removed ?? "#4b1d22";
    const gutter = this.gutter = Math.ceil(Math.max(3, String(this.lines.length).length) * cw) + 28 + (view ? 14 : 0) + (this.hunkActions ? 26 : 0);
    const width = Math.ceil(gutter + (longest + 4) * cw);
    const textW = Math.ceil((longest + 4) * cw);
    this.maxX = Math.max(0, textW - Math.max(0, this.viewW - gutter - BAR));
    if (this.xoff > this.maxX) this.xoff = this.maxX;
    const xoff = this.xoff;
    const focused = this.focus.is_focused(), r = this.range(), cur = this.cursor;
    const selBg = colors.selection ?? t.selection;
    const curLineBg = colors.lineHighlight ?? "#2c313a";

    return div().id("code-edit").relative().flex_1().min_h(0).bg(t.background).cursor_text()
      .track_focus(this.focus)
      .on_key_down((e, cx) => { if (this.key(e, cx, onSave)) { cx.stop_propagation(); this.reveal(); onKey?.(); cx.notify(); } })
      .on_mouse_down("left", (e, cx) => this.mouseDown(e, cx))
      .on_mouse_up("left", (_e, cx) => { this.dragging = false; if (this.bars.mouseUp()) cx.notify(); })
      .on_size_change((s, cx) => {
        const zoom = settings().zoom || 1, w = s.width / zoom, h = s.height / zoom;
        if (w !== this.viewW || h !== this.viewH) { this.viewW = w; this.viewH = h; cx.notify(); }
      })
      // Sideways wheel (trackpad, or Shift + wheel) moves the text horizontally.
      .on_scroll_wheel((e, cx) => {
        const dx = e.modifiers?.shift && !e.delta.x ? e.delta.y : e.delta.x;
        if (dx && this.maxX > 0) { const before = this.xoff; this.setX(this.xoff - dx); if (this.xoff !== before) { this.bars.poke(); cx.notify(); } }
      })
      .on_mouse_move((e, cx) => this.mouseMove(e, cx))
      .on_modifiers_changed((e, cx) => { if (!e.modifiers?.platform && this.link) { this.link = null; cx.notify(); } })
      .when(Boolean(this.link), el => el.cursor_pointer())
      // Measures the font's real cell width once.
      .child(div().id("code-measure").absolute().top(0).left(0).invisible().whitespace_nowrap().font_family(font.font_family).text_size(size)
        .on_size_change((s, cx) => { const w = s.width / 100; if (w > 0 && Math.abs(w - (this.charW ?? 0)) > 0.01) { this.charW = w; cx.notify(); } })
        .child("0".repeat(100)))
      .child(div().size_full().overflow_hidden()
        .child(v_flex().relative().h_full().w_full().font_family(font.font_family).text_size(size).text_color(colors.text)
          .child(v_virtual_list("code-edit-rows", count, lh, i => String(i), range => {
            const out = [];
            for (let v = range.start; v < range.end; v++) {
              const entry = view ? view.rows[v] : null;
              if (entry?.lens) { // a block's links: drawn over the list by drawLenses (rows can't take clicks)
                out.push(div().w_full().h(lh).bg(entry.lens.lensBg ?? t.background));
                continue;
              }
              if (entry && entry.line === undefined) { // a removed line (read-only)
                out.push(h_flex().relative().w_full().h(lh).items_center().whitespace_nowrap().overflow_hidden().bg(removedBg)
                  .child(div().w(gutter).flex_none().text_right().pr(16).text_color(t.dim).child("−"))
                  .child(h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden()
                    .child(h_flex().flex_none().ml(-xoff).children(entry.runs.map(([x, col]) => div().flex_none().text_color(col).child(x))))));
                continue;
              }
              const i = entry ? entry.line : v;
              const line = this.lines[i] ?? "";
              const added = Boolean(view && this.deco?.added.has(i)), blockBg = view?.lineBg.get(i);
              let row = h_flex().relative().w_full().h(lh).items_center().whitespace_nowrap().overflow_hidden();
              if (added) row = row.bg(addedBg);
              else if (blockBg) row = row.bg(blockBg);
              else if (focused && i === cur.line && !r) row = row.bg(curLineBg);
              if (r && i >= r[0].line && i <= r[1].line) {
                const a = i === r[0].line ? vcol(line, r[0].col) : 0, b = i === r[1].line ? vcol(line, r[1].col) : vcol(line, line.length) + 1;
                const left = a * cw - xoff, right = b * cw - xoff;
                if (right > 0) row = row.child(div().absolute().top(0).h(lh).left(gutter + Math.max(0, left)).w(Math.max(2, right - Math.max(0, left))).bg(selBg));
              }
              row = row.child(div().w(gutter).flex_none().text_right().pr(16).text_color(i === cur.line ? colors.text : t.dim).child(String(i + 1) + (view ? (added ? " +" : "  ") : "")))
                .child(h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden()
                  .child(h_flex().flex_none().ml(-xoff).children(linkRuns(this.rowAt(i, colors, fns) ?? [], this.link?.line === i && !line.includes("\t") ? this.link : null)
                    .map(([x, col, link]) => div().flex_none().text_color(link ? LINK : col).when(Boolean(link), d => d.underline()).child(x)))));
              const caret = vcol(line, cur.col) * cw - xoff;
              if (focused && i === cur.line && caret >= 0) row = row.child(div().absolute().top(2).h(lh - 4).w(2).left(gutter + caret).bg(colors.cursor ?? t.foreground));
              out.push(row);
            }
            return out;
          }).track_scroll(this.scroll).h_full())))
      .children(this.drawBars(t, count, lh, gutter, textW))
      .children(this.drawHunkActions(t, lh))
      .children(this.drawLenses(t, lh, gutter));
  }

  // The blocks' links (e.g. Accept Current Change | Accept Incoming Change), on their own row above
  // each block, like VS Code's CodeLens. A link without `run` is a plain label.
  drawLenses(t, lh, gutter) {
    if (!this.view?.lenses.length || !this.viewH) return [];
    const top = this.scroll.offset().y;
    return this.view.lenses.filter(v => (v + 1) * lh > top && v * lh < top + this.viewH).map(v => {
      const block = this.view.rows[v].lens, parts = [];
      block.lens.forEach((link, k) => {
        if (k) parts.push(div().flex_none().px(4).text_color(t.dim).child("|"));
        parts.push(div().id(`lens-${v}-${k}`).flex_none().text_color(link.color ?? t.muted)
          .when(Boolean(link.tip), el => el.tooltip(link.tip))
          .when(Boolean(link.run), el => el.cursor_pointer().hover(s => s.text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); link.run(cx); cx.notify(); }))
          .child(link.label));
      });
      return h_flex().id(`lens-${v}`).absolute().left(gutter).right(BAR).top(v * lh - top).h(lh).items_center()
        .overflow_hidden().whitespace_nowrap().text_size(11.5).children(parts);
    });
  }

  hunkAt(v) { return this.view?.hunks.find(h => v >= h.v0 && v < h.v1) ?? null; }

  // The block actions (e.g. revert / stage), at the left of the block under the mouse or the cursor.
  // Drawn over the list rather than in its rows: rows can't take clicks.
  drawHunkActions(t, lh) {
    if (!this.hunkActions || !this.view || !this.viewH) return [];
    const shown = new Set([this.hunkAt(this.hoverV), this.hunkAt(this.viewIndex(this.cursor.line))].filter(Boolean));
    const top = this.scroll.offset().y;
    return [...shown].filter(h => (h.v0 + 1) * lh > top && h.v0 * lh < top + this.viewH).map(h =>
      v_flex().id(`hunk-${h.v0}`).absolute().left(4).top(h.v0 * lh - top).w(22)
        .children(this.hunkActions.map((a, k) => div().id(`hunk-${h.v0}-${k}`).w(22).h(lh).flex().items_center().justify_center()
          .rounded(5).cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)) // Herdr's icon buttons
          .tooltip(a.tip)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { a.run(h, cx); this.bars.poke(); cx.notify(); })
          .child(a.icon.endsWith(".svg") ? svg(a.icon).size(14) : a.icon))));
  }

  // Rounded scrollbars (scrollbar.js): only when the text doesn't fit, and only while active.
  drawBars(t, count, lh, gutter, textW) {
    const W = this.viewW, H = this.viewH;
    if (!W || !H) return [];
    const contentH = count * lh, needY = contentH > H + 1, needX = this.maxX > 0;
    const rows = Math.max(1, Math.floor(H / lh) - 1), view = W - gutter - BAR;
    return [
      this.bars.bar("code-vbar", "y", t, {
        length: H - (needX ? BAR + 2 : 0), view: H, content: contentH, offset: this.scroll.offset().y,
        onTo: y => this.scrollToRow(Math.round(y / lh), count),
        onPage: dir => this.scrollToRow(Math.floor(this.scroll.offset().y / lh) + dir * rows, count),
      }),
      this.bars.bar("code-hbar", "x", t, {
        lead: gutter, length: W - gutter - (needY ? BAR + 2 : 0), view, content: view + this.maxX, offset: this.xoff,
        onTo: x => this.setX(x), onPage: dir => this.setX(this.xoff + dir * view * 0.9),
      }),
    ].filter(Boolean);
  }
}
