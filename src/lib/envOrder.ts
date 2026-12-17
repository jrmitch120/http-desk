// Environment order (GLOSSARY.md): the user's own order of a workspace's
// environments, kept as an app setting per workspace, never in the env files.
// Every list of environments in the window goes through `orderedNames`.

/**
 * `names` in `order`: the names the order includes first, in its order, then the
 * rest in their order in `names` (first-found). Names in the order that aren't in
 * `names` (missing from the files) are skipped. `$shared` is never part of either.
 */
export function orderedNames(names: readonly string[], order: readonly string[]): string[] {
  const present = new Set(names);
  const ordered = [...new Set(order)].filter((n) => present.has(n));
  const placed = new Set(ordered);
  return [...ordered, ...names.filter((n) => !placed.has(n))];
}

/**
 * The full order to edit: `order` as saved, names missing from the files kept in
 * their places, then `names` it doesn't include yet, in first-found order.
 */
export function fullOrder(names: readonly string[], order: readonly string[]): string[] {
  const all = [...new Set(order)];
  const placed = new Set(all);
  return [...all, ...names.filter((n) => !placed.has(n))];
}

/**
 * Moves `name` to index `to` among `shown` (the names a list shows, in order) and
 * returns the new `order`: only the shown names are rearranged, in the slots they
 * held in `order`; every other name keeps its place. `to` is clamped to the list;
 * `order` comes back unchanged (same array) if `name` isn't shown or doesn't move.
 * Every name in `shown` must be in `order` (see `fullOrder`).
 */
export function moveName(order: readonly string[], shown: readonly string[], name: string, to: number): string[] {
  const from = shown.indexOf(name);
  const target = Math.max(0, Math.min(shown.length - 1, to));
  if (from < 0 || from === target) return order as string[];
  const moved = shown.filter((n) => n !== name);
  moved.splice(target, 0, name);
  const isShown = new Set(shown);
  let next = 0;
  return order.map((n) => (isShown.has(n) ? moved[next++] : n));
}
