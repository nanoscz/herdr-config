// Herdr-style icon button shared by Files and Changes (copied to my-changes): a Lucide SVG at 14px
// in a 22px square, dim until hovered. `on: false` greys it out and ignores clicks.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { tr } from "./i18n.js";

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

/** writeTextFile's refusal when the file on disk is no longer the text the editor started from. */
export const isSaveConflict = e => /changed outside|stale/i.test(String(e?.message ?? e));

/**
 * The house dialog button: 28px, rounded 6; the primary one in the theme's accent with white text,
 * the secondary one raised.
 */
export function dialogButton(id, label, primary, t, run, busy = false) {
  return h_flex().id(id).flex_none().h(28).px(14).items_center().rounded(6).text_size(12.5)
    .bg(primary ? t.accent : t.raised).text_color(primary ? "#ffffff" : t.foreground)
    .when(busy, el => el.opacity(0.6))
    .when(!busy, el => el.cursor_pointer().hover(s => primary ? s.opacity(0.88) : s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); run(cx); }))
    .child(label);
}

/** A confirmation dialog centred over the panel: a bold title, grey text lines, Cancel + the action. */
export function confirmDialog(id, t, { title, lines, cancel, confirm, confirmLabel, cancelLabel, busy }) {
  return div().id(`${id}-backdrop`).absolute().inset_0().flex().items_center().justify_center().bg("#00000055")
    .on_mouse_down("left", (_e, cx) => cancel(cx))
    .child(v_flex().id(id).w(340).max_w_full().p(16).gap(8).rounded(10).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg().text_size(13)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().font_semibold().text_color(t.foreground).child(title))
      .children(lines.map(line => div().text_size(12).text_color(t.muted).child(line)))
      .child(h_flex().justify_end().gap(8).pt(6)
        .child(dialogButton(`${id}-cancel`, cancelLabel ?? tr("cancel"), false, t, cancel))
        .child(dialogButton(`${id}-ok`, confirmLabel, true, t, confirm, busy))));
}

/**
 * The card shown when a save finds the file changed on disk since it was opened (Files and Changes):
 * keep your version (overwrite the disk) or take the disk's (discard your edits). It looks like
 * Herdr's own notifications (mods/toast) — a warning dot, title, text — with the house dialog buttons, and floats over the panel's bottom-right corner where notifications appear.
 */
export function conflictBanner(id, t, name, { overwrite, discard, dismiss, busy, bottom = 12 }) {
  return h_flex().id(id).absolute().right(12).bottom(bottom).w(380).max_w_full().px(18).py(12).gap(12).items_start()
    .rounded(10).bg(t.popover).border_1().border_color(t.border).shadow_lg()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(div().mt(5).size(8).rounded(4).flex_none().bg(t.working ?? t.accent))
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child(tr("conflictTitle", { name })))
      .child(div().text_size(12).text_color(t.muted).child(tr("conflictBody")))
      .child(h_flex().justify_end().gap(8).pt(10)
        .child(dialogButton(`${id}-discard`, tr("conflictDiscard"), false, t, discard, busy))
        .child(dialogButton(`${id}-overwrite`, busy ? tr("saving") : tr("conflictOverwrite"), true, t, overwrite, busy))))
    .child(iconButton(`${id}-close`, "mods/workspace-chrome/x.svg", tr("conflictDismiss"), t, dismiss));
}
