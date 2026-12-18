// The Import wizard's Output folder and load errors (OpenApiImport.svelte).

const parts = (p: string) => p.split(/[\\/]/).filter((s) => s !== "" && s !== ".");
const isAbsolute = (p: string) => /^([\\/]|[A-Za-z]:[\\/]?)/.test(p);
/** The workspace's separator: `\` for a Windows path, else `/`. */
const separator = (root: string) => (root.includes("\\") && !root.includes("/") ? "\\" : "/");

/**
 * The folder `typed` names, as an absolute path: relative to the workspace `root` unless
 * absolute, without a trailing separator or `.`/`..` segments, in the root's separator
 * style. `inside`: whether it is a folder inside the workspace (always so without one).
 */
export function outputFolder(root: string | null, typed: string): { path: string; inside: boolean } {
  const text = typed.trim();
  if (!text) return { path: "", inside: false };
  if (!root) return { path: text.length > 1 ? text.replace(/[\\/]+$/, "") : text, inside: true };
  const sep = separator(root);
  const base = isAbsolute(text) ? text : root + sep + text;
  const drive = /^[A-Za-z]:/.exec(base)?.[0] ?? "";
  const out: string[] = [];
  for (const s of parts(base.slice(drive.length))) {
    if (s === "..") out.pop();
    else out.push(s);
  }
  const path = `${drive}${sep}${out.join(sep)}`;
  const rootPath = outputFolder(null, root).path;
  const same = (a: string, b: string) => (sep === "\\" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const inside = path.length > rootPath.length + 1 && same(path.slice(0, rootPath.length + 1), rootPath + sep);
  return { path, inside };
}

/** The folder at `path` as the Output folder field shows it: relative to the workspace when inside it. */
export function shownFolder(root: string | null, path: string): string {
  if (!root) return path;
  const sep = separator(root);
  const rootPath = outputFolder(null, root).path;
  return path.startsWith(rootPath + sep) ? path.slice(rootPath.length + 1).split(sep).join("/") : path;
}

/** A specification's load error in plain words: what a missing or unreadable file means, without the OS's error number. */
export function friendlyLoadError(message: string): string {
  const read = /^Could not read (.+?): (.*?)\s*\(os error (\d+)\)$/.exec(message);
  if (read) {
    const [, path, , code] = read;
    if (code === "2" || code === "3") return `Can't find ${path}.`;
    if (code === "13" || code === "5") return `Can't open ${path}: permission denied.`;
  }
  return message.replace(/\s*\(os error \d+\)/g, "");
}
