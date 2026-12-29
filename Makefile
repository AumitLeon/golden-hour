.PHONY: serve preview build shell lock check dev push-cachix help

CACHIX_CACHE ?= aumitleon

# Flake reference. Nix only sees files git tracks; in this jj repo a file is
# tracked once its change is committed (`jj commit` / `jj new`). For
# brand-new files still in the working-copy change, use: make build FLAKE=path:.
FLAKE ?= .

# Default target
help:
	@echo "🌅 Golden Hour — Nix workflow"
	@echo ""
	@echo "Available commands:"
	@echo "  make serve   - Vite dev server with hot reload (http://localhost:5173)"
	@echo "  make preview - Serve the built site via nginx on :8080"
	@echo "  make build   - Pure, reproducible build -> ./result"
	@echo "  make shell   - Enter the Nix dev shell"
	@echo "  make lock    - Refresh package-lock.json (ARGS=\"pkg\" to add a dep)"
	@echo "  make check   - Run flake checks (typecheck + build)"
	@echo "  make dev     - Alias for serve"
	@echo "  make push-cachix - Push the build closure to the Cachix cache"
	@echo "  make help    - Show this help message"
	@echo ""

# Live development server
serve:
	nix run $(FLAKE)#serve

# Serve the built site via nginx
preview:
	nix run $(FLAKE)#preview

# Pure, reproducible build (output symlinked at ./result)
build:
	nix build $(FLAKE)#site

# Interactive development shell
shell:
	nix develop $(FLAKE)

# Re-resolve package-lock.json without touching node_modules (a read-only
# link into the Nix store): npm runs on a scratch copy of the manifests.
# The next `nix develop` / `make serve` rebuilds node_modules from the lock.
#   make lock                       # after hand-editing package.json
#   make lock ARGS="d3-scale"       # add a dependency
#   make lock ARGS="-D @types/foo"  # add a dev dependency
lock:
	nix develop $(FLAKE) -c sh -c 'set -e; tmp=$$(mktemp -d); cp package.json package-lock.json "$$tmp"/; (cd "$$tmp" && npm install --package-lock-only --ignore-scripts --no-audit --no-fund $(ARGS)); cp "$$tmp"/package.json "$$tmp"/package-lock.json .; rm -rf "$$tmp"'

check:
	nix flake check $(FLAKE)

# Alias for serve
dev: serve

# Push the full build closure to Cachix. Requires a write-authed cachix CLI.
push-cachix: build
	nix-store -qR --include-outputs $$(nix path-info --derivation $(FLAKE)#site) \
		| grep -v '\.drv$$' \
		| cachix push $(CACHIX_CACHE)
