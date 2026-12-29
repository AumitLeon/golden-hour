# Golden Hour

A topographic light planner for photographers. Search for a place, tilt the
3D terrain, and scrub through the day to see where the sun is, which slopes
are lit, where ridges throw their shadows, and how the weather at that hour
will soften or flatten the light.

No backend, no accounts, no API keys: it's a static site that talks
directly to free public data sources from the browser. Built with
[Nix](https://nixos.org/).

## Quick start

With Nix (flakes enabled), nothing else needs to be installed on the host:

```bash
make serve      # Vite dev server with hot reload at http://localhost:5173
make preview    # serve the real Nix build via nginx at http://localhost:8080
make build      # produce the static site at ./result
```

> **jj + Nix flakes:** Nix only sees files that git tracks. In this
> colocated jj repo, a file is tracked once its change is committed
> (`jj commit` / `jj new`). For brand-new files still in the working-copy
> change, point the flake at the directory instead:
> `make serve FLAKE=path:.` (works for every target).

## Using it

- **Search** for a place or address, or paste `lat, lon`. **Click the map**
  to move the pin: weather, sun times, and bearing lines are computed for
  the pin.
- **Scrub the timeline** at the bottom. The track is coloured by the light
  phase for that place and date (night, twilight, blue hour, golden hour,
  day), and the bars underneath show hourly cloud cover (a blue cap means
  rain).
- **Keyboard:** `←` / `→` move 5 min, `Shift` + arrows move 1 h, `[` / `]`
  change the day, `Space` plays the day forward.
- **Bearing lines** from the pin: dashed orange is sunrise, dashed red is
  sunset, and solid yellow is the sun right now (shorter means higher).
- **"Light today"** lists blue hour, golden hour, sunrise/sunset (with
  bearing) and solar noon. Click any row to jump to it.
- The **URL hash** holds place, zoom, date and time, so a planned shot is a
  bookmarkable, shareable link.

## How the light is modelled

| Layer | What it shows | Source |
| --- | --- | --- |
| Sun position | Altitude/azimuth with refraction, twilight times | [SunCalc](https://github.com/mourner/suncalc) |
| Slope shading | MapLibre `hillshade` lit from the sun's actual bearing and altitude | Terrarium DEM tiles |
| **Cast shadows** | Terrain shadows thrown across valleys by distant ridges (see below) | Terrarium DEM tiles |
| **Building shadows** | At street zoom, buildings shadow streets, parks and each other, and shaded buildings darken | OpenFreeMap building footprints + `render_height` (OSM) |
| Weather | Hourly cloud layers, visibility, precipitation, **direct vs diffuse radiation** | [Open-Meteo](https://open-meteo.com/) |
| Colour grade | Sky, fog, warm/cool tint, brightness and saturation by sun altitude and cloud | `src/light.ts` |

**Cast shadows** are computed in a Web Worker (`src/shadow.worker.ts`).
Hillshade only shades each slope by its own orientation; it can't know that
a valley floor sits in the shadow of a ridge 2 km away. The worker stitches
elevation tiles covering the view, plus a margin so off-screen ridges still
count, into one heightmap. For each pixel it steps toward the sun, tracking
the steepest horizon angle, then compares that to the sun's altitude. Using
the sun's 0.53° disk gives a soft penumbra. While you drag the slider it
does a quick half-resolution pass, then refines.

**Building shadows** (toggle, on by default) kick in from about zoom 15. The
main thread reads building footprints and heights from the basemap's vector
tiles and sends them to the worker. The worker draws them into a fine
heightmap (about 1–4 m per pixel) on top of the terrain, then runs the same
trace. A coarse terrain-only grid with a kilometres-wide margin runs
alongside, so distant ridges still shade the town; each pixel takes the
darker of the two. For each building, the worker also measures how sunlit
its roof is, and the 3D blocks are tinted toward slate blue accordingly
(MapLibre feature state). Footprints are re-read only when the map goes idle
after new tiles load, so scrubbing the time doesn't re-send them.

**Weather → light.** The key quantity is the *direct fraction*: the share
of light that comes straight from the sun rather than scattered by cloud.
When the sun is high enough, it comes from Open-Meteo's
direct/diffuse radiation. Near the horizon it's estimated from the cloud
layers: low cloud blocks the sun almost completely, while high cirrus barely
dims it. That one number drives shadow opacity and slope-shading contrast,
how much golden-hour warmth survives, and how grey and flat the scene turns.

Weather coverage: the forecast API covers about 3 months back to 16 days
ahead. Older dates fall back automatically to the ERA5 historical archive
(which has no visibility data). Beyond 16 days ahead the app assumes a clear
sky and says so.

## How this repo builds with Nix

Everything is wired through [`flake.nix`](./flake.nix), with each concern in
its own module under [`nix/`](./nix):

- **`nix/node.nix`**: Node 22, plus npm dependencies pinned by
  `package-lock.json` through `importNpmLock`. It reads every package's URL
  and integrity hash straight from the lockfile, so there's no
  `npmDepsHash` to keep in sync. It also builds a `node_modules` in the
  store.
- **`nix/site.nix`**: the pure build (`packages.site`): `tsc --noEmit &&
  vite build`, output copied to the store. Same source, same output.
- **`nix/devshell.nix`** / **`nix/apps.nix`**: the dev shell and
  `nix run .#serve` symlink `./node_modules` to the store-built one. The
  host never runs `npm install`, and dev uses exactly the build's deps.
  (Vite's cache lives in `./.vite`, and its config loads with
  `--configLoader native`, so nothing writes into the read-only
  `node_modules`.)
- **`nix/preview.nix`**: nginx serving the built derivation, exactly as it
  will deploy.

## Commands

| Command | Description |
| --- | --- |
| `make serve` | Vite dev server with hot reload. |
| `make preview` | Serves the actual Nix build via nginx on :8080. |
| `make build` | Pure, reproducible build → `./result`. |
| `make shell` | Nix dev shell with Node, jj and git on `PATH` (direnv: `use flake`). |
| `make lock` | Re-resolve `package-lock.json`. Add deps with `make lock ARGS="pkg"` or `ARGS="-D @types/pkg"`. |
| `make check` | `nix flake check` (typecheck + build). |
| `make push-cachix` | Push the build closure to the `aumitleon` Cachix cache. |

Equivalent flake invocations: `nix run .#serve`, `nix run .#preview`,
`nix build .#site`, `nix develop`.

## Deployment

[`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) runs
`nix build .#site` on pushes to `main` (pulling from and pushing to the
Cachix cache) and publishes the result to GitHub Pages. Assets use relative
URLs (`base: "./"`), so the bundle works at a project path like
`/golden-hour/`.

## Data & attribution

- Basemap: [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles,
  © OpenStreetMap contributors
- Elevation: [Mapzen Terrarium tiles](https://registry.opendata.aws/terrain-tiles/)
  on AWS Open Data (USGS, SRTM, GMTED, ETOPO1 & others)
- Weather: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0)
- Geocoding: [Nominatim](https://nominatim.org/) / OpenStreetMap. Queried
  only on submit, to respect its 1 request/second policy.

## Known limits (v1)

- Buildings are flat-topped blocks from OSM footprints. Roof shapes and
  setbacks are ignored, and buildings without a height default to about 8 m.
  Coverage is excellent in big cities and patchier elsewhere.
- Each 3D building gets one shade value from its roof, so a block isn't
  split into a lit and a shaded half. The ground shadows are drawn
  accurately.
- Only buildings in loaded map tiles cast. A tower just off-screen may not
  shade the edge of the view until you pan toward it.
- Trees, bridges and towers without building data don't cast shadows.
  Lidar surface data (e.g. USGS 3DEP) would add them, region by region.
- Cloud cover is applied uniformly to the view, not as moving cloud shadows.
- Elevation resolution is roughly 10–30 m, depending on region. Small
  features like boulders, trees and narrow slots won't show.
