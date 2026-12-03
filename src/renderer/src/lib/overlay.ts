/**
 * Whether a menu, list or dialog is open, so the page's keyboard shortcuts leave keys to it.
 * A menu that is closing stays in the page for its exit animation (data-state="closed"): it no
 * longer counts, or a key pressed right after choosing from a menu would be lost.
 */
export const isOverlayOpen = (): boolean =>
  document.querySelector(
    ':is([role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]):not([data-state="closed"])',
  ) !== null;
