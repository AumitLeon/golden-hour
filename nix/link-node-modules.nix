# Shell snippet: point ./node_modules at the Nix-built node_modules.
# Only replaces a symlink (or nothing), never a real directory someone made
# with a manual `npm install`.
{ nodeModules }:
''
  if [ -L node_modules ] || [ ! -e node_modules ]; then
    ln -sfn ${nodeModules}/node_modules node_modules
  else
    echo "⚠️  ./node_modules is a real directory; leaving it alone (rm -rf it to use the Nix one)" >&2
  fi
''
