{
  description = "Golden Hour: topographic light & shadow planner for photographers (Vite + MapLibre, built with Nix)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};

        # Each concern lives in its own module under ./nix. They are plain
        # functions: this `let` passes each exactly the dependencies it needs,
        # so the call sites double as a dependency graph.
        node = import ./nix/node.nix { inherit pkgs; };
        inherit (node) nodejs nodeModules npmDeps;

        site = import ./nix/site.nix { inherit pkgs self nodejs npmDeps; };
        preview = import ./nix/preview.nix { inherit pkgs site; };

        siteApps = import ./nix/apps.nix {
          inherit pkgs nodejs nodeModules preview;
        };
        devShell = import ./nix/devshell.nix {
          inherit pkgs nodejs nodeModules;
        };
      in
      {
        packages = {
          default = site;
          site = site;
        };

        devShells.default = devShell;

        apps = {
          default = siteApps.serve;
          inherit (siteApps) serve preview;
        };

        checks.site = site;
      });
}
