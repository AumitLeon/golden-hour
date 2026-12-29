// Main-thread side of the cast-shadow layer: picks which tiles cover the
// view, gathers building footprints when zoomed in, asks the worker for a
// shadow raster, and drapes the result on the map as an image source. Only
// one request is in flight; newer ones coalesce.

import type { ImageSource, Map as MlMap } from "maplibre-gl";
import type { BuildingData, ShadowRequest, ShadowResult } from "./shadow-protocol";
import type { SunPosition } from "./sun";

export const SHADOW_SOURCE = "cast-shadows";
export const SHADOW_LAYER = "cast-shadows";

const MAX_TILES_ACROSS = 5;
/** Terrain-only shadows: Terrarium data runs out of detail past z14. */
const TERRAIN_MAX_ZOOM = 14;
/** Building shadows use a finer grid: z15 ≈ 3.6 m/px, z17 ≈ 0.9 m/px at 40°. */
const BUILDINGS_MIN_ZOOM = 15;
const BUILDINGS_MAX_ZOOM = 17;
/** Height used when OSM has no height or levels for a building. */
const DEFAULT_BUILDING_HEIGHT = 8;

function lon2tile(lon: number, z: number) {
  return ((lon + 180) / 360) * (1 << z);
}
function lat2tile(lat: number, z: number) {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * (1 << z);
}
function tile2lon(x: number, z: number) {
  return (x / (1 << z)) * 360 - 180;
}
function tile2lat(y: number, z: number) {
  const n = Math.PI - (2 * Math.PI * y) / (1 << z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export class ShadowLayer {
  private worker = new Worker(new URL("./shadow.worker.ts", import.meta.url), { type: "module" });
  private nextId = 1;
  private busy = false;
  private pending: ShadowRequest | null = null;
  private shownId = 0;
  private sun: SunPosition | null = null;
  private refineTimer = 0;
  /** Footprints for the current tile range; re-read when the map goes idle
   *  (vector tiles finish loading) rather than on every time-scrub frame. */
  private buildingCache: { region: string; data: BuildingData; ids: (string | number)[]; source: string } | null = null;
  /** Feature ids per building set, so late results still map to features. */
  private idsByKey = new Map<string, { ids: (string | number)[]; source: string }>();
  /** Last roof-light value pushed into feature state, per feature id. */
  private applied = new Map<string | number, number>();
  private shadeSource = "";
  /** Building set the worker already holds. */
  private workerBuildingsKey = "";
  enabled = true;
  buildingsEnabled = true;
  onStatus: (s: string) => void = () => {};
  onHint: (s: string) => void = () => {};

  constructor(private map: MlMap) {
    this.worker.onmessage = (e: MessageEvent<ShadowResult>) => this.receive(e.data);
    this.worker.onerror = (e) => {
      console.error("shadow worker", e);
      this.busy = false;
    };
  }

  /** Call on sun change or map move. `scrubbing` asks for a quick
   *  half-resolution pass now and a full one once things settle. */
  update(sun: SunPosition, scrubbing = false) {
    this.sun = sun;
    clearTimeout(this.refineTimer);
    this.updateHint();
    if (!this.enabled || sun.altitude < -1) {
      this.setVisible(false);
      return;
    }
    const req = this.buildRequest(sun, scrubbing ? 2 : 1);
    if (!req) return;
    if (scrubbing) {
      this.refineTimer = window.setTimeout(() => this.update(sun), 200);
    }
    if (this.busy) {
      this.pending = req;
    } else {
      this.send(req);
    }
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) this.setVisible(false);
    else if (this.sun) this.update(this.sun);
  }

  setBuildingsEnabled(on: boolean) {
    this.buildingsEnabled = on;
    if (!on) this.clearRoofLight();
    if (this.sun) this.update(this.sun);
  }

  /** Call when the map goes idle: newly loaded vector tiles may have added
   *  buildings to the view. Recomputes only if the footprint set changed. */
  refreshBuildings() {
    if (!this.enabled || !this.buildingsEnabled || !this.sun) return;
    if (this.map.getZoom() < BUILDINGS_MIN_ZOOM - 0.5) return;
    const before = this.cachedBuildingsKey();
    this.buildingCache = null;
    this.buildRequest(this.sun, 1, false); // re-reads footprints into the cache
    if (this.cachedBuildingsKey() !== before) this.update(this.sun);
  }

  private cachedBuildingsKey() {
    return this.buildingCache?.data.key;
  }

  private updateHint() {
    const zoomedOut = this.map.getZoom() < BUILDINGS_MIN_ZOOM - 0.5;
    this.onHint(this.enabled && this.buildingsEnabled && zoomedOut ? "Zoom in for building shadows" : "");
  }

  private setVisible(v: boolean) {
    if (this.map.getLayer(SHADOW_LAYER)) {
      this.map.setLayoutProperty(SHADOW_LAYER, "visibility", v ? "visible" : "none");
    }
  }

  private buildRequest(sun: SunPosition, stride: 1 | 2, attach = true, allowBuildings = true): ShadowRequest | null {
    const zoom = this.map.getZoom();
    const withBuildings = allowBuildings && this.buildingsEnabled && Math.round(zoom) >= BUILDINGS_MIN_ZOOM;
    const maxZ = withBuildings ? BUILDINGS_MAX_ZOOM : TERRAIN_MAX_ZOOM;
    const z = Math.max(3, Math.min(maxZ, Math.round(zoom)));
    const center = this.map.getCenter();
    const b = this.map.getBounds();
    const cx = Math.floor(lon2tile(center.lng, z));
    const cy = Math.floor(lat2tile(center.lat, z));
    const half = Math.floor(MAX_TILES_ACROSS / 2);
    const n = 1 << z;
    const x0 = Math.max(cx - half, Math.floor(lon2tile(b.getWest(), z)));
    const x1 = Math.min(cx + half, Math.floor(lon2tile(b.getEast(), z)));
    const y0 = Math.max(cy - half, Math.floor(lat2tile(Math.min(b.getNorth(), 85), z)), 0);
    const y1 = Math.min(cy + half, Math.floor(lat2tile(Math.max(b.getSouth(), -85), z)), n - 1);
    if (x1 < x0 || y1 < y0) return null;
    const margin = 2;
    const req: ShadowRequest = {
      id: this.nextId++,
      z,
      x0,
      y0,
      x1,
      y1,
      margin,
      lat: center.lat,
      sunAltitude: sun.altitude,
      sunAzimuth: sun.azimuth,
      stride,
    };
    if (withBuildings) {
      const data = this.buildings(z, x0, y0, x1, y1, margin);
      // No footprints (yet): a fine grid would only cost time. Use the
      // terrain-only request; the idle refresh retries once tiles load.
      if (!data || data.heights.length === 0) return this.buildRequest(sun, stride, attach, false);
      {
        req.buildingsKey = data.key;
        if (attach && data.key !== this.workerBuildingsKey) req.buildings = data;
      }
    }
    return req;
  }

  /** Building footprints + heights from the basemap's vector tiles. */
  private buildings(z: number, x0: number, y0: number, x1: number, y1: number, m: number): BuildingData | null {
    const region = `${z}:${x0}:${y0}:${x1}:${y1}:${m}`;
    if (this.buildingCache?.region === region) return this.buildingCache.data;

    // Whichever source the style draws its `building` layer from.
    const layer = this.map
      .getStyle()
      .layers.find((l) => "source-layer" in l && l["source-layer"] === "building") as
      | { source: string; "source-layer": string }
      | undefined;
    if (!layer) return null;
    const features = this.map.querySourceFeatures(layer.source, { sourceLayer: "building" });

    const west = tile2lon(x0 - m, z);
    const east = tile2lon(x1 + 1 + m, z);
    const north = tile2lat(y0 - m, z);
    const south = tile2lat(y1 + 1 + m, z);

    const ids: (string | number)[] = [];
    const coords: number[] = [];
    const ringStarts: number[] = [];
    const ringPoly: number[] = [];
    const heights: number[] = [];
    let checksum = 0;
    for (const f of features) {
      const p = f.properties ?? {};
      if (p.hide_3d === true || p.hide_3d === "true") continue; // drawn by its building:parts
      let h = Number(p.render_height ?? p.height);
      if (!(h > 0)) h = DEFAULT_BUILDING_HEIGHT;
      const g = f.geometry;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      for (const poly of polys) {
        const outer = poly[0];
        if (!outer?.length) continue;
        const [lon, lat] = outer[0];
        if (lon < west || lon > east || lat < south || lat > north) continue;
        const pi = heights.length;
        heights.push(h);
        ids.push(f.id ?? -1);
        checksum += h + lon * 1e3;
        for (const ring of poly) {
          ringStarts.push(coords.length / 2);
          ringPoly.push(pi);
          for (const [x, y] of ring) coords.push(x, y);
        }
      }
    }
    ringStarts.push(coords.length / 2);
    const data: BuildingData = {
      key: `${region}:${heights.length}:${coords.length}:${checksum.toFixed(1)}`,
      coords: new Float64Array(coords),
      ringStarts: new Uint32Array(ringStarts),
      ringPoly: new Uint32Array(ringPoly),
      heights: new Float32Array(heights),
    };
    this.buildingCache = { region, data, ids, source: layer.source };
    this.idsByKey.set(data.key, { ids, source: layer.source });
    while (this.idsByKey.size > 4) this.idsByKey.delete(this.idsByKey.keys().next().value!);
    return data;
  }

  /** Push each building's sunlit fraction into MapLibre feature state;
   *  the building layers' colour expressions read it (see MapView). */
  private applyRoofLight(r: ShadowResult) {
    if (!r.buildingLit || !r.buildingsKey) return;
    const meta = this.idsByKey.get(r.buildingsKey);
    if (!meta) return;
    this.shadeSource = meta.source;
    const target = { source: meta.source, sourceLayer: "building" };
    for (let i = 0; i < r.buildingLit.length; i++) {
      const v = r.buildingLit[i];
      const id = meta.ids[i];
      if (Number.isNaN(v) || id === -1) continue;
      const q = Math.round(v * 20) / 20;
      if (this.applied.get(id) === q) continue;
      this.applied.set(id, q);
      this.map.setFeatureState({ ...target, id }, { lit: q });
    }
  }

  /** Forget all building shading (buildings toggled off). */
  clearRoofLight() {
    if (!this.shadeSource || !this.applied.size) return;
    this.map.removeFeatureState({ source: this.shadeSource, sourceLayer: "building" });
    this.applied.clear();
  }

  private send(req: ShadowRequest) {
    this.busy = true;
    this.onStatus("Casting shadows…");
    if (req.buildings) this.workerBuildingsKey = req.buildings.key;
    this.worker.postMessage(req);
  }

  private receive(r: ShadowResult) {
    this.busy = false;
    console.debug(
      `shadows z${r.z} ${r.x1 - r.x0 + 1}x${r.y1 - r.y0 + 1} tiles, ${r.buildingCount} buildings: ` +
        `fetch ${r.ms.fetch.toFixed(0)}ms, march ${r.ms.march.toFixed(0)}ms`,
    );
    if (r.id > this.shownId) {
      this.shownId = r.id;
      const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
        [tile2lon(r.x0, r.z), tile2lat(r.y0, r.z)],
        [tile2lon(r.x1 + 1, r.z), tile2lat(r.y0, r.z)],
        [tile2lon(r.x1 + 1, r.z), tile2lat(r.y1 + 1, r.z)],
        [tile2lon(r.x0, r.z), tile2lat(r.y1 + 1, r.z)],
      ];
      const src = this.map.getSource(SHADOW_SOURCE) as ImageSource | undefined;
      if (src) {
        src.updateImage({ image: r.bitmap, coordinates });
        if (this.enabled && (this.sun?.altitude ?? -90) >= -1) this.setVisible(true);
      }
      this.applyRoofLight(r);
    }
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      this.send(p);
    } else {
      this.onStatus("");
    }
  }
}
