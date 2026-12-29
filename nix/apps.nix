# Runnable entry points: `nix run .#serve` and `nix run .#preview`.
{ pkgs, nodejs, nodeModules, preview }:
let
  linkNodeModules = import ./link-node-modules.nix { inherit nodeModules; };
in
{
  # `nix run .#serve`: Vite dev server with hot reload, on all interfaces
  # (0.0.0.0) like the portfolio's `jekyll serve`, so other devices on the
  # LAN (e.g. a phone) can open it.
  serve = {
    type = "app";
    program =
      let
        serve = pkgs.writeShellScriptBin "serve" ''
          set -e
          ${linkNodeModules}
          export PATH="${nodejs}/bin:$PATH"
          echo "🌅 Vite dev server (hot reload)"
          exec ${nodejs}/bin/node node_modules/vite/bin/vite.js --configLoader native --host 0.0.0.0 "$@"
        '';
      in
      "${serve}/bin/serve";
  };

  # `nix run .#preview`: build the site and serve it behind nginx.
  preview = {
    type = "app";
    program = "${preview}/bin/preview";
  };
}
