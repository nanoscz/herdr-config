// Rounded scrollbars drawn by the mod (Herdr's own can't be rounded), shown only while something
// happens: the area scrolls, the mouse moves over it, or a thumb is dragged. Then they fade out.
import { div } from "gpui-kit";
import { settings } from "herdr";

export const BAR = 8, GAP = 2, MIN_THUMB = 28;
const SHOW_MS = 1000, FADE_MS = 300;

export class AutoBars {
  constructor() { this.at = 0; this.drag = null; this.last = 0; this.lastOffset = null; }

  /** Something happened: show the bars again. */
  poke() { this.at = Date.now(); }

  /** 1 while active, then fading to 0 (in fifths, so a fade is a handful of renders). */
  alpha() {
    if (this.drag) return 1;
    const d = Date.now() - this.at;
    if (d < SHOW_MS) return 1;
    if (d >= SHOW_MS + FADE_MS) return 0;
    return Math.round((1 - (d - SHOW_MS) / FADE_MS) * 5) / 5;
  }

  /**
   * Call often (every ~50 ms) with the area's scroll offset. Returns true when a render is
   * needed: the offset moved (the bars show) or the fade advanced.
   */
  tick(offset) {
    let moved = false;
    if (offset !== undefined) {
      const key = typeof offset === "object" ? `${offset.x},${offset.y}` : String(offset);
      if (this.lastOffset !== null && key !== this.lastOffset) { this.poke(); moved = true; }
      this.lastOffset = key;
    }
    const a = this.alpha(), changed = a !== this.last;
    this.last = a;
    return moved || changed;
  }

  /** Mouse moved over the area. Returns true when a render is needed. */
  mouseMove(e) {
    if (this.drag) {
      if (e.pressed_button !== "left") { this.drag = null; return true; }
      const d = this.drag, zoom = settings().zoom || 1;
      const px = ((d.axis === "y" ? e.position.y : e.position.x) - d.start) / zoom;
      d.onTo(d.from + px * d.ratio);
      this.poke();
      return true;
    }
    const hidden = this.alpha() < 1;
    this.poke();
    return hidden;
  }

  mouseUp() { const was = Boolean(this.drag); this.drag = null; return was; }

  /**
   * One bar, or null when the content fits or the bar is hidden.
   * axis "y": along the right edge; "x": along the bottom.
   * length: room for the bar; lead: space before it (e.g. a gutter); view/content/offset: the
   * scroll state along that axis; onTo(offset) scrolls there; onPage(-1 | 1) pages.
   */
  bar(id, axis, t, { length, lead = 0, view, content, offset, onTo, onPage }) {
    if (!(content > view + 1) || !(length > 0)) return null;
    const a = this.alpha();
    if (a <= 0) return null;
    const track = length - GAP * 2;
    if (track < MIN_THUMB) return null;
    const max = content - view, thumb = Math.max(MIN_THUMB, track * view / content);
    const pos = (track - thumb) * Math.max(0, Math.min(1, offset / max));
    const y = axis === "y", color = t.dim ?? "#7f848e";
    const base = div().id(id).absolute().rounded(BAR / 2).cursor_default();
    const lane = y ? base.top(lead + GAP).right(GAP).w(BAR).h(track) : base.left(lead + GAP).bottom(GAP).h(BAR).w(track);
    const knob = div().id(`${id}-thumb`).absolute().rounded(BAR / 2).bg(color)
      .opacity((this.drag?.axis === axis ? 0.8 : 0.45) * a);
    return lane
      .on_mouse_down("left", (e, cx) => { // a click on the track pages toward it
        cx.stop_propagation();
        const at = y ? e.local_position?.y ?? 0 : e.local_position?.x ?? 0;
        onPage(at < pos ? -1 : 1); this.poke(); cx.notify();
      })
      .child((y ? knob.left(0).top(pos).w(BAR).h(thumb) : knob.top(0).left(pos).h(BAR).w(thumb))
        .hover(s => s.opacity(0.75))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.drag = { axis, start: y ? e.position.y : e.position.x, from: offset, ratio: max / Math.max(1, track - thumb), onTo };
          this.poke(); cx.notify();
        }));
  }
}
