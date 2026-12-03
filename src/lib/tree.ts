// The workspace tree the explorer shows (`TreeNode`, from the shell).
import type { TreeNode } from "./types";

/** Whether `path` is a Request file (`.http` / `.rest`). */
export function isRequestFile(path: string): boolean {
  return /\.(http|rest)$/i.test(path);
}

/** The Request files under `node` (itself, if it is one), in the order the Explorer
 *  shows them. Any other file the Explorer lists is left out. */
export function requestFiles(node: TreeNode): string[] {
  if (node.kind === "file") return isRequestFile(node.path) ? [node.path] : [];
  return (node.children ?? []).flatMap(requestFiles);
}

/** The node at `path` under `node` (itself included). */
export function findNode(node: TreeNode, path: string): TreeNode | undefined {
  if (node.path === path) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, path);
    if (found) return found;
  }
}
