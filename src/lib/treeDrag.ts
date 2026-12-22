import type { ExplorerRow } from "./store.svelte";

/** The drag data type of the Explorer rows a drag carries (`app.actingRows` of the row
 *  it starts on), as JSON. */
export const DRAGGED_ROWS = "text/x-httpdesk-rows";

/** The drag data type of a drag that starts on a request row, which only the rows of that
 *  request's file accept: a type of its own, as a drag-over can read a drag's types but
 *  not its data. */
export const DRAGGED_REQUEST = "text/x-httpdesk-request";

/** Whether a drag over an Explorer row carries data of `type`. */
export const carries = (e: DragEvent, type: string): boolean => !!e.dataTransfer?.types.includes(type);

/** The Explorer rows dropped, or null when the drop carries none (not an Explorer drag). */
export function droppedRows(e: DragEvent): ExplorerRow[] | null {
  const data = e.dataTransfer?.getData(DRAGGED_ROWS);
  return data ? (JSON.parse(data) as ExplorerRow[]) : null;
}
