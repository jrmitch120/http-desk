// The "Discard changes" menu item (GLOSSARY), one builder for every menu that offers it
// (the Explorer's rows, a tab), so its wording and when it shows stay the same.
import { app, type DiscardScope } from "./store.svelte";
import type { MenuItem } from "./menu.svelte";

/** Discard changes on `scope`, a danger item (docs/controls.md: in the menu's last group),
 *  offered only while there are unsaved edits there to throw away. */
export function discardChangesItem(scope: DiscardScope): MenuItem[] {
  const has = scope.kind === "selection" ? app.hasUnsavedEditsIn(scope.rows) : app.hasUnsavedEdits(scope.path, scope.kind === "request" ? scope.key : undefined);
  return has ? [{ label: "Discard changes", icon: "undo", danger: true, action: () => app.discardChanges(scope) }] : [];
}
