// Dragging a row to another place in its list: a drop line above or below the row under
// the pointer shows where it will land (`.drop-before` / `.drop-after`, src/app.css).

/** Where dropping `e` puts the dragged row: before or after the row under the pointer, by that row's midpoint. */
export function dropSide(e: DragEvent): "before" | "after" {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientY < box.top + box.height / 2 ? "before" : "after";
}

/** Whether drag-leave `e` leaves the row: moving onto a part of it (its name, a badge) doesn't. */
export const leavesRow = (e: DragEvent): boolean => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null);
