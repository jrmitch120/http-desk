// Paths as the OS compares them, for a command from a Terminal (ADR-0016, #349).
// Windows compares paths without regard to letter case, so a file named in another
// case is the same file; macOS and Linux compare them as written.
import type { OS } from "./platform";

const parts = (path: string, os: OS) => {
  const split = path.split(/[\\/]+/).filter(Boolean);
  return os === "windows" ? split.map((part) => part.toLowerCase()) : split;
};

/** Whether `a` and `b` (absolute) name the same path, as `os` compares them. */
export function samePath(a: string, b: string, os: OS): boolean {
  const [x, y] = [parts(a, os), parts(b, os)];
  return x.length === y.length && x.every((part, i) => part === y[i]) && /^[\\/]/.test(a) === /^[\\/]/.test(b);
}

/**
 * Whether absolute `path` is in workspace folder `root`, as `os` compares paths, and
 * doesn't climb out of it with `..`.
 */
export function inWorkspace(root: string, path: string, os: OS): boolean {
  const [base, full] = [parts(root, os), parts(path, os)];
  return (
    full.length > base.length &&
    base.every((part, i) => part === full[i]) &&
    !full.some((part) => part === "." || part === "..") &&
    /^[\\/]/.test(path) === /^[\\/]/.test(root)
  );
}
