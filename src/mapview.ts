import * as maplibregl from "maplibre-gl";
import type { Map as MlMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 looks for its worker next to its own module URL, which a
// bundler moves. Have Vite bundle the worker and tell MapLibre where it is.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { Light } from "./light";
import { SHADOW_LAYER, SHADOW_SOURCE } from "./shadows";
import type { SunPosition } from "./sun";

// Keyless, free sources:
//  - Basemap: OpenFreeMap (OpenMapTiles schema, OSM data)
//  - Elevation: Mapzen/Tilezen "Terrarium" tiles on the AWS Open Data registry
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const TERRARIUM_TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const TERRAIN_ATTRIBUTION =
  '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank">Terrain: Mapzen, USGS, SRTM, GMTED, ETOPO1 & others</a>';
const WEATHER_ATTRIBUTION = '<a href="https://open-meteo.com/" target="_blank">Weather: Open-Meteo</a>';

export interface MapViewOptions {
  container: HTMLElement;
  center: [number, number];
  zoom: number;
}

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export class MapView {
  readonly map: MlMap;
  private marker: maplibregl.Marker;
  private ready: Promise<void>;
  private terrainOn = true;
  private buildingPaint: { id: string; prop: "fill-color" | "fill-extrusion-color"; base: unknown }[] = [];
  private buildingShade = -1;

  constructor(opts: MapViewOptions) {
    this.map = new maplibregl.Map({
      container: opts.container,
      style: STYLE_URL,
      center: opts.center,
      zoom: opts.zoom,
      pitch: 55,
      maxPitch: 80,
      attributionControl: false,
      canvasContextAttributes: { antialias: true },
    });
    this.map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    this.map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
    this.map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution: [TERRAIN_ATTRIBUTION, WEATHER_ATTRIBUTION],
      }),
      "bottom-right",
    );

    const el = document.createElement("div");
    el.className = "pin";
    this.marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
      .setLngLat(opts.center)
      .addTo(this.map);

    // Compact attribution starts expanded and only folds on the first drag;
    // fold it at load so the credits don't spill over the timeline. The (i)
    // button still opens it.
    this.map.once("load", () => {
      opts.container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    });

    this.ready = new Promise((resolve) => {
      this.map.once("style.load", () => {
        this.installLayers();
        resolve();
      });
    });
  }

  whenReady() {
    return this.ready;
  }

  private installLayers() {
    const map = this.map;
    map.addSource("terrain-dem", {
      type: "raster-dem",
      tiles: [TERRARIUM_TILES],
      encoding: "terrarium",
      tileSize: 256,
      maxzoom: 15,
      attribution: "",
    });
    // A separate DEM source for hillshade is recommended by MapLibre.
    map.addSource("hillshade-dem", {
      type: "raster-dem",
      tiles: [TERRARIUM_TILES],
      encoding: "terrarium",
      tileSize: 256,
      maxzoom: 15,
    });
    map.setTerrain({ source: "terrain-dem", exaggeration: 1 });

    // Insert our layers beneath labels so text stays readable.
    const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    map.addLayer(
      {
        id: "sun-hillshade",
        type: "hillshade",
        source: "hillshade-dem",
        paint: {
          "hillshade-method": "basic",
          "hillshade-illumination-anchor": "map",
          "hillshade-shadow-color": "#28325e",
          "hillshade-accent-color": "#323a62",
        },
      },
      firstSymbol,
    );
    map.addSource(SHADOW_SOURCE, {
      type: "image",
      // 1×1 transparent placeholder until the worker delivers.
      url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      coordinates: [
        [0, 0.001],
        [0.001, 0.001],
        [0.001, 0],
        [0, 0],
      ],
    });
    map.addLayer(
      {
        id: SHADOW_LAYER,
        type: "raster",
        source: SHADOW_SOURCE,
        paint: { "raster-fade-duration": 0, "raster-resampling": "linear" },
      },
      firstSymbol,
    );

    // Buildings: remember each building layer's colour so shaded buildings
    // can be blended toward a shadow tone (see setBuildingShade).
    for (const l of map.getStyle().layers) {
      if (!("source-layer" in l) || l["source-layer"] !== "building") continue;
      if (l.type === "fill-extrusion") {
        map.setPaintProperty(l.id, "fill-extrusion-vertical-gradient", true);
        this.buildingPaint.push({ id: l.id, prop: "fill-extrusion-color", base: map.getPaintProperty(l.id, "fill-extrusion-color") });
      } else if (l.type === "fill") {
        this.buildingPaint.push({ id: l.id, prop: "fill-color", base: map.getPaintProperty(l.id, "fill-color") });
      }
    }
  }

  /** Darken buildings in proportion to their roof's sunlit fraction (the
   *  `lit` feature state, 0..1, set by ShadowLayer). `strength` is how hard
   *  the light is right now: 0 under overcast or at night leaves buildings
   *  at their normal colour. */
  setBuildingShade(strength: number) {
    const s = Math.round(Math.max(0, Math.min(1, strength)) * 20) / 20;
    if (s === this.buildingShade) return;
    this.buildingShade = s;
    for (const p of this.buildingPaint) {
      if (!this.map.getLayer(p.id)) continue;
      const base = typeof p.base === "string" ? p.base : "hsl(35,8%,85%)";
      const shaded = shadeColor(base, 0.58 * s);
      this.map.setPaintProperty(p.id, p.prop, [
        "interpolate",
        ["linear"],
        ["coalesce", ["feature-state", "lit"], 1],
        0,
        shaded,
        1,
        base,
      ]);
    }
  }

  setPin(lngLat: [number, number]) {
    this.marker.setLngLat(lngLat);
  }

  toggleTerrain(): boolean {
    this.terrainOn = !this.terrainOn;
    this.map.setTerrain(this.terrainOn ? { source: "terrain-dem", exaggeration: 1 } : null);
    this.map.easeTo({ pitch: this.terrainOn ? 55 : 0, duration: 600 });
    return this.terrainOn;
  }

  applyLight(sun: SunPosition, light: Light) {
    const map = this.map;
    if (!map.getLayer("sun-hillshade")) return;
    const altClamped = Math.max(0.5, Math.min(90, sun.altitude));
    const sunUp = sun.altitude > -0.5;
    // Across sunset the light goes from directional sun to the whole sky
    // dome: fade the hillshade to a soft, near-overhead "skylight" shading.
    const upness = Math.max(0, Math.min(1, (sun.altitude + 4) / 5));
    const k = upness * upness * (3 - 2 * upness);
    const illumAlt = 60 + (Math.max(1.5, altClamped) - 60) * k;

    map.setPaintProperty("sun-hillshade", "hillshade-illumination-direction", sun.azimuth);
    map.setPaintProperty("sun-hillshade", "hillshade-illumination-altitude", illumAlt);
    map.setPaintProperty(
      "sun-hillshade",
      "hillshade-exaggeration",
      0.08 + (Math.min(1, light.hillshadeExaggeration) - 0.08) * k,
    );
    map.setPaintProperty("sun-hillshade", "hillshade-highlight-color", light.hillshadeHighlight);

    map.setPaintProperty(SHADOW_LAYER, "raster-opacity", 0.1 + 0.5 * light.shadowStrength);

    map.setLight({
      anchor: "map",
      position: [1.5, sun.azimuth, sunUp ? 90 - altClamped : 88],
      color: light.lightColor,
      intensity: light.lightIntensity,
    });

    map.setSky({
      "sky-color": light.skyColor,
      "horizon-color": light.horizonColor,
      "fog-color": light.fogColor,
      "sky-horizon-blend": 0.6,
      "horizon-fog-blend": 0.6,
      "fog-ground-blend": light.fogGroundBlend,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 10, 1, 12, 0],
    });
  }

}

/** Darken and cool an `hsl(...)` colour by `amount` (0..1), the
 *  way shade under a clear sky goes bluish. */
function shadeColor(color: string, amount: number): string {
  let rgb: [number, number, number] = [222, 217, 210];
  const m = color.match(/hsla?\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%/);
  if (m) rgb = hslToRgb(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100);
  // Blend in RGB (not hue) toward slate blue: open shade under a clear sky.
  const SHADE: [number, number, number] = [48, 56, 84];
  const c = rgb.map((v, i) => Math.round(v + (SHADE[i] - v) * amount));
  return `rgb(${c.join(",")})`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

