// Builds the `httpdesk` CLI (crates/httpdesk-cli) and puts it, named `httpdesk`, in a
// `cli/` folder of its own, where the app's Terminals find it (src-tauri/src/cli.rs).
//
//   node scripts/build-cli.mjs [--release] [--target <triple>] [--bundle]
//
// Without --bundle the folder is beside the built program in Cargo's target folder
// (`target/debug/cli/`), which is beside the app's own program in development: `pnpm
// tauri dev` runs this first. With --bundle it is `src-tauri/cli/`, which
// `tauri.cli.conf.json` puts in the app's resources: the release workflow runs this
// with --release --bundle (and the bundle's --target) before `tauri build`.
//
// The Cargo binary is `httpdesk-cli` because the app's own is already `httpdesk`.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const bundle = args.includes("--bundle");
const cargoArgs = args.filter((a) => a !== "--bundle");

const build = spawnSync(
  "cargo",
  ["build", "-p", "httpdesk-cli", "--bin", "httpdesk-cli", "--message-format=json-render-diagnostics", ...cargoArgs],
  { cwd: root, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
);
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

// Cargo names the program it built, wherever CARGO_TARGET_DIR or --target put it.
const program = build.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map((line) => JSON.parse(line))
  .find((m) => m.reason === "compiler-artifact" && m.target?.name === "httpdesk-cli" && m.executable)?.executable;
if (!program) {
  console.error("cargo built no httpdesk-cli program");
  process.exit(1);
}

const folder = bundle ? join(root, "src-tauri", "cli") : join(dirname(program), "cli");
// Only the CLI is in the folder: it goes first on a Terminal's PATH.
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
const cli = join(folder, `httpdesk${extname(basename(program))}`);
copyFileSync(program, cli);
console.log(cli);
