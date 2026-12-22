import type { ExplorerRow } from "./store.svelte";

/** The drag data type of the Explorer rows a drag carries (`app.actingRows` of the row
 *  it starts on), as JSON. */
export const DRAGGED_ROWS = "text/x-httpdesk-rows";

/** The Explorer rows dropped, or null when the drop carries none (not an Explorer drag). */
export function droppedRows(e: DragEvent): ExplorerRow[] | null {
  const data = e.dataTransfer?.getData(DRAGGED_ROWS);
  return data ? (JSON.parse(data) as ExplorerRow[]) : null;
}
