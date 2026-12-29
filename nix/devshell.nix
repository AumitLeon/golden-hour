# `nix develop` (or direnv): the impure, watch-friendly dev loop.
{ pkgs, nodejs, nodeModules }:
let
  linkNodeModules = import ./link-node-modules.nix { inherit nodeModules; };
in
pkgs.mkShell {
  buildInputs = [
    nodejs
    pkgs.jujutsu
    pkgs.git
  ];
  shellHook = ''
    ${linkNodeModules}
    export PATH="$PWD/node_modules/.bin:$PATH"
    echo "🌅 Golden Hour — Nix dev shell (node $(node --version))"
    echo ""
    echo "  nix run .#serve      # Vite dev server with hot reload"
    echo "  nix build .#site     # pure, reproducible build -> ./result"
    echo "  nix run .#preview    # serve the built site via nginx"
    echo "  make lock ARGS=pkg   # add a dep / refresh package-lock.json"
  '';
}
