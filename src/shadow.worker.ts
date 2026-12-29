/// <reference lib="webworker" />
// Cast-shadow raster, computed off the main thread.
//
// MapLibre's hillshade only shades each slope by its own orientation; it
// cannot tell that a valley floor sits in the shadow of a ridge 2 km away,
// or that a street sits in the shadow of the tower across it. Here we build
// a heightmap (Terrarium elevation tiles, plus building blocks when zoomed
// in) and, for every output pixel, march toward the sun tracking the
// steepest horizon angle. Comparing that horizon to the sun's altitude, with
// the sun's ~0.53° disk for a soft penumbra, gives the visible fraction.
//
// Street zoom uses two scales: a fine grid (≈1–4 m/px) of terrain + buildings
// for nearby occluders, and a coarse (z14) terrain grid with a wide margin so
// distant ridges still shade the town. A pixel's light is the minimum of both.

import {
  EARTH_CIRCUMFERENCE,
  type BuildingData,
  type ShadowRequest,
  type ShadowResult,
} from "./shadow-protocol";

declare const self: DedicatedWorkerGlobalScope;

const TILE = 256;
const DEM_MAX_ZOOM = 15; // Terrarium's deepest level; finer grids upsample it
const COARSE_ZOOM = 14;
const TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const SUN_RADIUS = (0.265 * Math.PI) / 180;

// --- DEM tiles ---------------------------------------------------------------
const tileCache = new Map<string, Promise<Float32Array | null>>();
const MAX_TILES = 500;

function cached(key: string, make: () => Promise<Float32Array | null>) {
  let p = tileCache.get(key);
  if (p) {
    tileCache.delete(key); // LRU touch
    tileCache.set(key, p);
    return p;
  }
  p = make();
  tileCache.set(key, p);
  if (tileCache.size > MAX_TILES) tileCache.delete(tileCache.keys().next().value!);
  return p;
}

function fetchTerrarium(z: number, x: number, y: number): Promise<Float32Array | null> {
  return cached(`${z}/${x}/${y}`, async () => {
    try {
      const res = await fetch(`${TERRARIUM}/${z}/${x}/${y}.png`);
      if (!res.ok) return null;
      const bmp = await createImageBitmap(await res.blob());
      const c = new OffscreenCanvas(TILE, TILE);
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      const px = ctx.getImageData(0, 0, TILE, TILE).data;
      const h = new Float32Array(TILE * TILE);
      for (let i = 0; i < h.length; i++) {
        h[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
      }
      return h;
    } catch {
      return null;
    }
  });
}

/** Elevation tile at any zoom: real data up to z15, bilinear upsample beyond. */
function loadDem(z: number, x: number, y: number): Promise<Float32Array | null> {
  const n = 1 << z;
  if (y < 0 || y >= n) return Promise.resolve(null);
  x = ((x % n) + n) % n;
  if (z <= DEM_MAX_ZOOM) return fetchTerrarium(z, x, y);
  return cached(`${z}/${x}/${y}`, async () => {
    const d = z - DEM_MAX_ZOOM;
    const px = x >> d;
    const py = y >> d;
    const parent = await fetchTerrarium(DEM_MAX_ZOOM, px, py);
    if (!parent) return null;
    const sub = 1 << d;
    const ox = ((x - (px << d)) * TILE) / sub;
    const oy = ((y - (py << d)) * TILE) / sub;
    const out = new Float32Array(TILE * TILE);
    for (let j = 0; j < TILE; j++) {
      const sy = Math.min(TILE - 1.001, Math.max(0, oy + (j + 0.5) / sub - 0.5));
      const iy = sy | 0;
      const fy = sy - iy;
      for (let i = 0; i < TILE; i++) {
        const sx = Math.min(TILE - 1.001, Math.max(0, ox + (i + 0.5) / sub - 0.5));
        const ix = sx | 0;
        const fx = sx - ix;
        const k = iy * TILE + ix;
        out[j * TILE + i] =
          parent[k] * (1 - fx) * (1 - fy) +
          parent[k + 1] * fx * (1 - fy) +
          parent[k + TILE] * (1 - fx) * fy +
          parent[k + TILE + 1] * fx * fy;
      }
    }
    return out;
  });
}

// --- height grids ------------------------------------------------------------
interface Grid {
  key: string;
  z: number;
  /** Tile coordinates of the grid's top-left tile (margin included). */
  tx0: number;
  ty0: number;
  w: number;
  h: number;
  heights: Float32Array;
  maxH: number;
  /** Up to ROOF_SAMPLES grid cells per building polygon (CSR layout). */
  roofStart?: Uint32Array;
  roofCells?: Int32Array;
}

const ROOF_SAMPLES = 24;

interface TileRange {
  z: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  margin: number;
}

async function buildTerrain(r: TileRange, key: string): Promise<Grid> {
  const { z, x0, y0, x1, y1, margin: m } = r;
  const tx = x1 - x0 + 1 + 2 * m;
  const ty = y1 - y0 + 1 + 2 * m;
  const w = tx * TILE;
  const h = ty * TILE;
  const heights = new Float32Array(w * h);
  const jobs: Promise<void>[] = [];
  for (let j = 0; j < ty; j++) {
    for (let i = 0; i < tx; i++) {
      jobs.push(
        loadDem(z, x0 - m + i, y0 - m + j).then((t) => {
          if (!t) return;
          for (let row = 0; row < TILE; row++) {
            heights.set(t.subarray(row * TILE, (row + 1) * TILE), (j * TILE + row) * w + i * TILE);
          }
        }),
      );
    }
  }
  await Promise.all(jobs);
  return { key, z, tx0: x0 - m, ty0: y0 - m, w, h, heights, maxH: maxOf(heights) };
}

function maxOf(a: Float32Array) {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
  return m;
}

/** Raise every cell inside a footprint to (lowest ground under it + height).
 *  Footprints are scan-converted with the even-odd rule, so courtyards
 *  (inner rings) stay open. Overlapping or duplicated footprints (vector
 *  tiles repeat buildings that straddle tile edges) just take the max. */
function rasterizeBuildings(g: Grid, b: BuildingData) {
  const ground = g.heights.slice();
  const nPoly = b.heights.length;
  const roofStart = new Uint32Array(nPoly + 1);
  const roofCells: number[] = [];
  const n = 1 << g.z;
  const { coords, ringStarts, ringPoly, heights: bh } = b;
  const nRings = ringPoly.length;
  const xs: number[] = [];
  const cells: number[] = [];
  // Ring vertices in grid pixel space, reused per polygon.
  let px = new Float64Array(0);
  let py = new Float64Array(0);

  for (let ring = 0; ring < nRings; ) {
    const poly = ringPoly[ring];
    let end = ring;
    while (end < nRings && ringPoly[end] === poly) end++;
    const vStart = ringStarts[ring];
    const vEnd = ringStarts[end];
    const nv = vEnd - vStart;
    if (px.length < nv) {
      px = new Float64Array(nv * 2);
      py = new Float64Array(nv * 2);
    }
    let minY = Infinity;
    let maxY = -Infinity;
    for (let v = 0; v < nv; v++) {
      const lon = coords[(vStart + v) * 2];
      const lat = coords[(vStart + v) * 2 + 1];
      const s = Math.sin((lat * Math.PI) / 180);
      const my = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
      px[v] = (((lon + 180) / 360) * n - g.tx0) * TILE;
      py[v] = (my * n - g.ty0) * TILE;
      if (py[v] < minY) minY = py[v];
      if (py[v] > maxY) maxY = py[v];
    }

    cells.length = 0;
    let base = Infinity;
    const rowFrom = Math.max(0, Math.floor(minY));
    const rowTo = Math.min(g.h - 1, Math.ceil(maxY));
    for (let row = rowFrom; row <= rowTo; row++) {
      const yc = row + 0.5;
      xs.length = 0;
      for (let rr = ring; rr < end; rr++) {
        const a0 = ringStarts[rr] - vStart;
        const a1 = ringStarts[rr + 1] - vStart;
        for (let i = a0; i < a1; i++) {
          const j = i + 1 < a1 ? i + 1 : a0;
          const ay = py[i];
          const by = py[j];
          if (ay <= yc !== by <= yc) xs.push(px[i] + ((yc - ay) * (px[j] - px[i])) / (by - ay));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const from = Math.max(0, Math.ceil(xs[k] - 0.5));
        const to = Math.min(g.w - 1, Math.floor(xs[k + 1] - 0.5));
        for (let col = from; col <= to; col++) {
          const idx = row * g.w + col;
          cells.push(idx);
          if (ground[idx] < base) base = ground[idx];
        }
      }
    }
    const top = base + bh[poly];
    for (const idx of cells) if (g.heights[idx] < top) g.heights[idx] = top;
    // An evenly spread subset of the footprint, to read its roof light later.
    const step = Math.max(1, Math.floor(cells.length / ROOF_SAMPLES));
    for (let k = Math.floor(step / 2); k < cells.length; k += step) roofCells.push(cells[k]);
    roofStart[poly + 1] = roofCells.length;
    ring = end;
  }
  // Polygons with no rings (none expected) inherit the previous end offset.
  for (let p = 1; p <= nPoly; p++) if (roofStart[p] < roofStart[p - 1]) roofStart[p] = roofStart[p - 1];
  g.roofStart = roofStart;
  g.roofCells = new Int32Array(roofCells);
  g.maxH = maxOf(g.heights);
}

let coarseGrid: Grid | null = null;
let fineGrid: Grid | null = null;
let buildings: BuildingData | null = null;

async function getGrid(slot: "coarse" | "fine", r: TileRange, b: BuildingData | null): Promise<Grid> {
  const key = `${r.z}:${r.x0}:${r.y0}:${r.x1}:${r.y1}:${r.margin}:${b?.key ?? "-"}`;
  const current = slot === "coarse" ? coarseGrid : fineGrid;
  if (current?.key === key) return current;
  const g = await buildTerrain(r, key);
  if (b) rasterizeBuildings(g, b);
  if (slot === "coarse") coarseGrid = g;
  else fineGrid = g;
  return g;
}

// --- ray march ---------------------------------------------------------------
/** Visible sun fraction (0..1) for the grid's inner area, i.e. without its
 *  margin. With stride 2 only every other pixel is marched and copied. */
function march(g: Grid, margin: number, r: ShadowRequest): { vis: Float32Array; w: number; h: number } {
  const off = margin * TILE;
  const ow = g.w - 2 * off;
  const oh = g.h - 2 * off;
  const vis = new Float32Array(ow * oh);
  const mpp = (EARTH_CIRCUMFERENCE * Math.cos((r.lat * Math.PI) / 180)) / (TILE * (1 << g.z));

  const alt = (r.sunAltitude * Math.PI) / 180;
  const az = (r.sunAzimuth * Math.PI) / 180;
  const dx = Math.sin(az);
  const dy = -Math.cos(az); // grid y grows southward
  // Beyond these horizon slopes the sun's disk is fully hidden / fully visible.
  const tanTop = Math.tan(alt + SUN_RADIUS);
  const tanBottom = Math.tan(Math.max(alt - SUN_RADIUS, -1.5));
  const atanTop = Math.atan(tanTop);
  const atanSpan = atanTop - Math.atan(tanBottom);
  const { w, h, heights, maxH } = g;
  const maxDist = Math.hypot(w, h);
  const stride = r.stride;

  for (let y = 0; y < oh; y += stride) {
    for (let x = 0; x < ow; x += stride) {
      const gx0 = x + off;
      const gy0 = y + off;
      const h0 = heights[gy0 * w + gx0];
      let horizon = -Infinity; // max tan(elevation angle) seen so far
      let t = 1;
      while (t < maxDist) {
        const dist = t * mpp;
        // Nothing further can rise above the bottom of the sun's disk.
        if ((maxH - h0) / dist < tanBottom) break;
        const sx = gx0 + dx * t;
        const sy = gy0 + dy * t;
        if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) break;
        // Bilinear sample keeps long shadows from stair-stepping.
        const ix = sx | 0;
        const iy = sy | 0;
        const fx = sx - ix;
        const fy = sy - iy;
        const i0 = iy * w + ix;
        const hs =
          heights[i0] * (1 - fx) * (1 - fy) +
          heights[i0 + 1] * fx * (1 - fy) +
          heights[i0 + w] * (1 - fx) * fy +
          heights[i0 + w + 1] * fx * fy;
        const slope = (hs - h0) / dist;
        if (slope > horizon) {
          horizon = slope;
          if (horizon >= tanTop) break; // sun fully hidden
        }
        t += 1 + t / 40;
      }
      const v =
        horizon >= tanTop ? 0 : horizon <= tanBottom ? 1 : (atanTop - Math.atan(horizon)) / atanSpan;
      for (let sy = 0; sy < stride && y + sy < oh; sy++) {
        for (let sx = 0; sx < stride && x + sx < ow; sx++) vis[(y + sy) * ow + x + sx] = v;
      }
    }
  }
  return { vis, w: ow, h: oh };
}

/** Shadow alpha image; the raster fades out over its last few pixels so its
 *  edge doesn't show. Pure black + alpha avoids premultiplication issues. */
function toImage(vis: Float32Array, w: number, h: number): ImageData {
  const FADE = 32;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const edge = Math.min(1, Math.min(x, y, w - 1 - x, h - 1 - y) / FADE);
      out[(y * w + x) * 4 + 3] = (1 - vis[y * w + x]) * edge * 255;
    }
  }
  return new ImageData(out, w, h);
}

/** Mean sunlit fraction over each building's sampled roof cells. */
function roofLight(g: Grid, off: number, vis: Float32Array, w: number, h: number): Float32Array | undefined {
  const { roofStart, roofCells } = g;
  if (!roofStart || !roofCells) return undefined;
  const out = new Float32Array(roofStart.length - 1);
  for (let p = 0; p < out.length; p++) {
    let sum = 0;
    let n = 0;
    for (let k = roofStart[p]; k < roofStart[p + 1]; k++) {
      const idx = roofCells[k];
      const x = (idx % g.w) - off;
      const y = Math.floor(idx / g.w) - off;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      sum += vis[y * w + x];
      n++;
    }
    out[p] = n ? sum / n : NaN;
  }
  return out;
}

self.onmessage = async (e: MessageEvent<ShadowRequest>) => {
  const r = e.data;
  if (r.buildings) buildings = r.buildings;
  const b = r.buildingsKey && buildings?.key === r.buildingsKey ? buildings : null;
  const t0 = performance.now();

  let vis: Float32Array;
  let w: number;
  let h: number;
  let tFetch: number;
  let buildingLit: Float32Array | undefined;

  if (!b || r.z <= COARSE_ZOOM) {
    const g = await getGrid("coarse", r, null);
    tFetch = performance.now();
    ({ vis, w, h } = march(g, r.margin, r));
  } else {
    // Fine: terrain + buildings around the view. Coarse: terrain only, but
    // with a margin kilometres wide so distant mountains still count.
    const d = r.z - COARSE_ZOOM;
    const coarseRange: TileRange = {
      z: COARSE_ZOOM,
      x0: r.x0 >> d,
      y0: r.y0 >> d,
      x1: r.x1 >> d,
      y1: r.y1 >> d,
      margin: 2,
    };
    const [fine, coarse] = await Promise.all([getGrid("fine", r, b), getGrid("coarse", coarseRange, null)]);
    tFetch = performance.now();
    ({ vis, w, h } = march(fine, r.margin, r));
    const c = march(coarse, coarseRange.margin, r);
    // Fine pixel -> coarse pixel: same world position at 2^d coarser scale.
    const scale = 1 / (1 << d);
    const offX = (r.x0 - (coarseRange.x0 << d)) * TILE;
    const offY = (r.y0 - (coarseRange.y0 << d)) * TILE;
    for (let y = 0; y < h; y++) {
      const cy = Math.min(c.h - 1, ((y + offY + 0.5) * scale) | 0);
      for (let x = 0; x < w; x++) {
        const cx = Math.min(c.w - 1, ((x + offX + 0.5) * scale) | 0);
        const cv = c.vis[cy * c.w + cx];
        if (cv < vis[y * w + x]) vis[y * w + x] = cv;
      }
    }
    buildingLit = roofLight(fine, r.margin * TILE, vis, w, h);
  }

  const bitmap = await createImageBitmap(toImage(vis, w, h));
  const msg: ShadowResult = {
    id: r.id,
    bitmap,
    z: r.z,
    x0: r.x0,
    y0: r.y0,
    x1: r.x1,
    y1: r.y1,
    buildingCount: b ? b.heights.length : 0,
    buildingsKey: buildingLit ? b!.key : undefined,
    buildingLit,
    ms: { fetch: tFetch - t0, march: performance.now() - tFetch },
  };
  self.postMessage(msg, buildingLit ? [bitmap, buildingLit.buffer] : [bitmap]);
};
