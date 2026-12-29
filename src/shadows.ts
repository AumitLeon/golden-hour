// Main-thread side of the cast-shadow layer: picks which DEM tiles cover the
// view, asks the worker for a shadow raster, and drapes the result on the map
// as an image source. Only one request is in flight; newer ones coalesce.

import type { ImageSource, Map as MlMap } from "maplibre-gl";
import type { ShadowRequest, ShadowResult } from "./shadow-protocol";
import type { SunPosition } from "./sun";

export const SHADOW_SOURCE = "cast-shadows";
export const SHADOW_LAYER = "cast-shadows";

const MAX_TILES_ACROSS = 5;
const MAX_DEM_ZOOM = 14;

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
  enabled = true;
  onStatus: (s: string) => void = () => {};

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

  private setVisible(v: boolean) {
    if (this.map.getLayer(SHADOW_LAYER)) {
      this.map.setLayoutProperty(SHADOW_LAYER, "visibility", v ? "visible" : "none");
    }
  }

  private buildRequest(sun: SunPosition, stride: 1 | 2): ShadowRequest | null {
    const zoom = this.map.getZoom();
    const z = Math.max(3, Math.min(MAX_DEM_ZOOM, Math.round(zoom)));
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
    return {
      id: this.nextId++,
      z,
      x0,
      y0,
      x1,
      y1,
      margin: 2,
      lat: center.lat,
      sunAltitude: sun.altitude,
      sunAzimuth: sun.azimuth,
      stride,
    };
  }

  private send(req: ShadowRequest) {
    this.busy = true;
    this.onStatus("Casting shadows…");
    this.worker.postMessage(req);
  }

  private receive(r: ShadowResult) {
    this.busy = false;
    console.debug(`shadows z${r.z} ${r.x1 - r.x0 + 1}x${r.y1 - r.y0 + 1} tiles: fetch ${r.ms.fetch.toFixed(0)}ms, march ${r.ms.march.toFixed(0)}ms`);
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
