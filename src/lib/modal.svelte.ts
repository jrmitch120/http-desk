// The one place that decides "is a modal or dialog open?". Every modal and
// dialog renders through Modal.svelte, which counts itself in here while it is
// on screen, so the answer stays right however the store tracks open modals
// and queued dialogs. It's reactive: the native menu greys out app commands
// while it's true.
import { untrack } from "svelte";

let open = $state(0);

/** True while any modal or dialog is on screen. */
export function modalOpen(): boolean {
  return open > 0;
}

/** How many modals and dialogs are on screen (a dialog opened from a modal makes two). */
export function openModals(): number {
  return open;
}

/** The topmost modal or dialog box on screen (the last opened), or null. */
export function topmostModal(): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>('[aria-modal="true"]');
  return all[all.length - 1] ?? null;
}

/**
 * Counts a modal as on screen until the returned function is called
 * (Modal.svelte, from an effect: the count isn't one of its dependencies).
 */
export function trackModal(): () => void {
  untrack(() => open++);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    untrack(() => open--);
  };
}

/** Who takes focus in place of an element that has left the page (`handFocusOver`). */
const focusStandIns = new WeakMap<Element, () => void>();

/**
 * Says that `focus` takes focus in place of `el`, which is about to leave the page: a
 * modal that opened from `el` calls it on closing instead of focusing `el`.
 */
export function handFocusOver(el: Element, focus: () => void) {
  focusStandIns.set(el, focus);
}

/** Gives focus back to `el` (Modal.svelte, on closing), or to its stand-in if `el` has left the page. */
export function returnFocus(el: Element | null) {
  if (!(el instanceof HTMLElement)) return;
  if (el.isConnected) el.focus();
  else focusStandIns.get(el)?.();
}
