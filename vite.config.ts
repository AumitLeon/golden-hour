import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset URLs so the bundle works at any path (e.g. a GitHub
  // Pages project site at /golden-hour/) and straight from the Nix store.
  base: "./",
  // node_modules is a read-only link into the Nix store; keep Vite's
  // pre-bundle cache out of it.
  cacheDir: ".vite",
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
