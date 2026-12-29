/// <reference lib="webworker" />
// Terrain cast-shadow raster, computed off the main thread.
//
// MapLibre's hillshade only shades each slope by its own orientation; it
// cannot tell that a valley floor sits in the shadow of a ridge 2 km away.
// Here we stitch Terrarium elevation tiles into one heightmap and, for every
// output pixel, march toward the sun tracking the steepest horizon angle.
// Comparing that horizon to the sun's altitude (with the sun's ~0.53° disk
// for a soft penumbra) gives the fraction of the sun that is visible.

import { EARTH_CIRCUMFERENCE, type ShadowRequest, type ShadowResult } from "./shadow-protocol";

declare const self: DedicatedWorkerGlobalScope;

const TILE = 256;
const TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const SUN_RADIUS = (0.265 * Math.PI) / 180;

// --- tile cache -----------------------------------------------------------
const tileCache = new Map<string, Promise<Float32Array | null>>();
const MAX_TILES = 400;

function loadTile(z: number, x: number, y: number): Promise<Float32Array | null> {
  const n = 1 << z;
  if (y < 0 || y >= n) return Promise.resolve(null);
  x = ((x % n) + n) % n;
  const key = `${z}/${x}/${y}`;
  let p = tileCache.get(key);
  if (p) {
    tileCache.delete(key); // LRU touch
    tileCache.set(key, p);
    return p;
  }
  p = (async () => {
    try {
      const res = await fetch(`${TERRARIUM}/${key}.png`);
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
  })();
  tileCache.set(key, p);
  if (tileCache.size > MAX_TILES) tileCache.delete(tileCache.keys().next().value!);
  return p;
}

// --- stitched grid (reused while only the time changes) ----------------------
interface Grid {
  key: string;
  w: number;
  h: number;
  heights: Float32Array;
  maxH: number;
}
let grid: Grid | null = null;

async function getGrid(r: ShadowRequest): Promise<Grid> {
  const { z, x0, y0, x1, y1, margin: m } = r;
  const key = `${z}:${x0}:${y0}:${x1}:${y1}:${m}`;
  if (grid?.key === key) return grid;
  const tx = x1 - x0 + 1 + 2 * m;
  const ty = y1 - y0 + 1 + 2 * m;
  const w = tx * TILE;
  const h = ty * TILE;
  const heights = new Float32Array(w * h);
  const jobs: Promise<void>[] = [];
  for (let j = 0; j < ty; j++) {
    for (let i = 0; i < tx; i++) {
      jobs.push(
        loadTile(z, x0 - m + i, y0 - m + j).then((t) => {
          if (!t) return;
          for (let row = 0; row < TILE; row++) {
            heights.set(t.subarray(row * TILE, (row + 1) * TILE), (j * TILE + row) * w + i * TILE);
          }
        }),
      );
    }
  }
  await Promise.all(jobs);
  let maxH = -Infinity;
  for (let i = 0; i < heights.length; i++) if (heights[i] > maxH) maxH = heights[i];
  grid = { key, w, h, heights, maxH };
  return grid;
}

// --- ray march ------------------------------------------------------------
function march(g: Grid, r: ShadowRequest): Uint8ClampedArray<ArrayBuffer> {
  const { z, margin, sunAltitude, sunAzimuth, lat } = r;
  const off = margin * TILE;
  const ow = g.w - 2 * off;
  const oh = g.h - 2 * off;
  const out = new Uint8ClampedArray(ow * oh * 4);
  const mpp = (EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180)) / (TILE * (1 << z));

  const alt = (sunAltitude * Math.PI) / 180;
  const az = (sunAzimuth * Math.PI) / 180;
  const dx = Math.sin(az);
  const dy = -Math.cos(az); // grid y grows southward
  // Beyond this horizon slope the sun disk is fully hidden / fully visible.
  const tanTop = Math.tan(alt + SUN_RADIUS);
  const tanBottom = Math.tan(Math.max(alt - SUN_RADIUS, -1.5));
  const { w, h, heights, maxH } = g;
  const maxDist = Math.hypot(w, h);

  const stride = r.stride;
  // Fade the raster out over its last few pixels so its edge does not show.
  const FADE = 32;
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
      let visible: number;
      if (horizon >= tanTop) visible = 0;
      else if (horizon <= tanBottom) visible = 1;
      else visible = (Math.atan(tanTop) - Math.atan(horizon)) / (Math.atan(tanTop) - Math.atan(tanBottom));
      const edge = Math.min(1, Math.min(x, y, ow - 1 - x, oh - 1 - y) / FADE);
      // Pure black + alpha: no premultiplication ambiguity in the GL upload.
      const a = (1 - visible) * edge * 255;
      for (let sy = 0; sy < stride && y + sy < oh; sy++) {
        for (let sx = 0; sx < stride && x + sx < ow; sx++) {
          out[((y + sy) * ow + x + sx) * 4 + 3] = a;
        }
      }
    }
  }
  return out;
}

self.onmessage = async (e: MessageEvent<ShadowRequest>) => {
  const r = e.data;
  const t0 = performance.now();
  const g = await getGrid(r);
  const tFetch = performance.now();
  const off = r.margin * TILE;
  const ow = g.w - 2 * off;
  const oh = g.h - 2 * off;
  const data = march(g, r);
  const bitmap = await createImageBitmap(new ImageData(data, ow, oh));
  const msg: ShadowResult = {
    id: r.id,
    bitmap,
    z: r.z,
    x0: r.x0,
    y0: r.y0,
    x1: r.x1,
    y1: r.y1,
    ms: { fetch: tFetch - t0, march: performance.now() - tFetch },
  };
  self.postMessage(msg, [bitmap]);
};
