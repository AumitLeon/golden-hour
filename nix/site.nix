# --- The built site: `nix build` -----------------------------------------
# A fully static bundle (index.html + hashed JS/CSS). No backend: the app
# talks to keyless public APIs (map tiles, elevation tiles, Open-Meteo,
# Nominatim) straight from the browser.
{ pkgs, self, nodejs, npmDeps }:
let
  fs = pkgs.lib.fileset;
in
pkgs.buildNpmPackage {
  # Bare `name` (no version) so the store path ends in `golden-hour`.
  name = "golden-hour";
  inherit nodejs npmDeps;
  npmConfigHook = pkgs.importNpmLock.npmConfigHook;

  # Explicit rather than `fileset.gitTracked` because that reads .git,
  # which the flake's source copy in the store does not carry.
  src = fs.toSource {
    root = ../.;
    fileset = fs.unions [
      ../package.json
      ../package-lock.json
      ../tsconfig.json
      ../vite.config.ts
      ../index.html
      ../src
      ../public
    ];
  };

  env = {
    # Shown in the app's footer: the revision this bundle was built from,
    # "<sha>-dirty" when the tree had uncommitted changes.
    VITE_BUILD_REV = self.shortRev or self.dirtyShortRev or "dev";
  };

  # `npm run build` = typecheck + vite build -> ./dist
  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r dist/. $out/
    runHook postInstall
  '';
}
