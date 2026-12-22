// The workspace tree the explorer shows (`TreeNode`, from the shell).
import type { FileKind, TreeNode } from "./types";

/** Whether `path` is a Request file (`.http` / `.rest`). */
export function isRequestFile(path: string): boolean {
  return /\.(http|rest)$/i.test(path);
}

/** What the file `node` is: a Request file, an environment file or another file.
 *  Undefined for a folder. */
export function fileKindOf(node: TreeNode): FileKind | undefined {
  if (node.kind !== "file") return undefined;
  return node.fileKind ?? (isRequestFile(node.path) ? "request" : "other");
}

/** The Request files under `node` (itself, if it is one), in the order the Explorer
 *  shows them. Any other file the Explorer lists is left out. */
export function requestFiles(node: TreeNode): string[] {
  if (node.kind === "file") return fileKindOf(node) === "request" ? [node.path] : [];
  return (node.children ?? []).flatMap(requestFiles);
}

/** Every folder and file path under `node` (itself first), in the order the Explorer
 *  shows them. */
export function treePaths(node: TreeNode): string[] {
  return [node.path, ...(node.children ?? []).flatMap(treePaths)];
}

/** The node at `path` under `node` (itself included), paths compared by `same` (as written by default). */
export function findNode(node: TreeNode, path: string, same = (a: string, b: string) => a === b): TreeNode | undefined {
  if (same(node.path, path)) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, path, same);
    if (found) return found;
  }
}
