# --- Node toolchain + npm dependencies, pinned by package-lock.json ------
# importNpmLock reads every package's URL and integrity hash straight from
# package-lock.json, so there is no separate npmDepsHash to keep in sync:
# the lockfile *is* the pin. Run `make lock` after changing package.json.
{ pkgs }:
let
  nodejs = pkgs.nodejs_22;
  npmRoot = ../.;
in
{
  inherit nodejs;

  # Fetched tarballs, consumed by buildNpmPackage for the pure build.
  npmDeps = pkgs.importNpmLock { inherit npmRoot; };

  # A ready-made node_modules in the store. The dev shell and `nix run
  # .#serve` symlink ./node_modules to it, so the host never runs
  # `npm install` and dev uses byte-for-byte the same deps as the build.
  nodeModules = pkgs.importNpmLock.buildNodeModules {
    inherit nodejs npmRoot;
  };
}
