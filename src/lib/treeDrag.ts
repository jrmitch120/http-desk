import type { ExplorerRow } from "./store.svelte";

/** The drag data type of Explorer rows dragged (`app.draggedRows`), as JSON. */
export const DRAGGED_ROWS = "text/x-httpdesk-rows";

/** The Explorer rows a drag carries, or null when it carries none (not an Explorer drag). */
export function draggedRows(e: DragEvent): ExplorerRow[] | null {
  const data = e.dataTransfer?.getData(DRAGGED_ROWS);
  return data ? (JSON.parse(data) as ExplorerRow[]) : null;
}
