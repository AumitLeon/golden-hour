import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset URLs so the bundle works at any path (e.g. a GitHub
  // Pages project site at /golden-hour/) and straight from the Nix store.
  base: "./",
  // node_modules is a read-only link into the Nix store; keep Vite's
  // pre-bundle cache out of it.
  cacheDir: ".vite",
  server: {
    // `make serve` binds 0.0.0.0. Besides IPs and localhost (always allowed),
    // accept mDNS names (vm-dev.local) and Tailscale MagicDNS (*.ts.net).
    // A leading dot matches the domain and all its subdomains.
    allowedHosts: [".local", ".ts.net"],
  },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
