// Herdr-style icon button shared by Files and Changes (copied to my-changes): a Lucide SVG at 14px
// in a 22px square, dim until hovered. `on: false` greys it out and ignores clicks.
import { div, svg } from "gpui-kit";

export const ICON = name => name.includes("/") ? name : `mods/my-files/${name}.svg`;

export function iconButton(id, icon, tip, t, run, on = true) {
  return div().id(id).w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
    .text_color(t.dim).when(!on, d => d.opacity(0.4))
    .when(on, d => d.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); run(cx); }))
    .tooltip(tip)
    .child(svg(ICON(icon)).size(14));
}
