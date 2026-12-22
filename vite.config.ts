import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { textCoreWasm } from "./scripts/textCoreWasm.ts";
import { crispBlockGlyphs } from "./scripts/crispBlockGlyphs.ts";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [svelte(), textCoreWasm(), crispBlockGlyphs()],
  // Not pre-bundled in dev, so crispBlockGlyphs transforms it as it does in builds.
  optimizeDeps: { exclude: ["@xterm/addon-webgl"] },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 2000 },
  // The guardrails read stylesheets with ?raw, which Vitest empties unless CSS is processed.
  test: { include: ["src/**/*.test.ts", "scripts/**/*.test.ts"], css: true },
});
