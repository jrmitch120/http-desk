// Paths as the OS compares them, for a command from a Terminal (ADR-0016, #349).
// Windows compares paths without regard to letter case, so a file named in another
// case is the same file; macOS and Linux compare them as written.
import type { OS } from "./platform";

/** `path` as `os` compares it: its parts, and whether it starts at the root. */
const split = (path: string, os: OS) => {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return { rooted: /^[\\/]/.test(path), parts: os === "windows" ? parts.map((part) => part.toLowerCase()) : parts };
};
type Split = ReturnType<typeof split>;

/** Whether `path` starts with all of `start`'s parts, both from the root or neither. */
const startsWith = (path: Split, start: Split) => path.rooted === start.rooted && start.parts.every((part, i) => part === path.parts[i]);

/** Whether `a` and `b` (absolute) name the same path, as `os` compares them. */
export function samePath(a: string, b: string, os: OS): boolean {
  const [x, y] = [split(a, os), split(b, os)];
  return x.parts.length === y.parts.length && startsWith(x, y);
}

/**
 * Whether absolute `path` is in workspace folder `root`, as `os` compares paths, and
 * doesn't climb out of it with `..`.
 */
export function inWorkspace(root: string, path: string, os: OS): boolean {
  const [base, full] = [split(root, os), split(path, os)];
  return full.parts.length > base.parts.length && startsWith(full, base) && !full.parts.some((part) => part === "." || part === "..");
}
