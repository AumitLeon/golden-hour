// Sunrise / sunset / current-sun bearing lines from the pin, drawn as an SVG
// overlay rather than as map layers. Map line layers are draped on the
// ground, so in 3D, buildings and terrain hide them; projecting the ground
// points to the screen and drawing on top keeps them readable everywhere.

import type { Map as MlMap } from "maplibre-gl";
import { EARTH_CIRCUMFERENCE } from "./shadow-protocol";
import type { DayTimes, SunPosition } from "./sun";

export interface SunLineLabels {
  sunrise: string;
  sunset: string;
  sun: string;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export class SunLines {
  private pin: [number, number] | null = null;
  private sun: SunPosition | null = null;
  private times: DayTimes | null = null;
  private labels: SunLineLabels = { sunrise: "", sunset: "", sun: "" };
  private frame = 0;

  constructor(
    private map: MlMap,
    private svg: SVGSVGElement,
  ) {
    // Re-project on every camera change so the lines stay glued to the ground.
    const schedule = () => {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
      });
    };
    map.on("move", schedule);
    map.on("resize", schedule);
    // Terrain tiles arriving changes ground heights under the endpoints.
    map.on("idle", schedule);
  }

  set(pin: [number, number], sun: SunPosition, times: DayTimes | null, labels: SunLineLabels) {
    this.pin = pin;
    this.sun = sun;
    this.times = times;
    this.labels = labels;
    this.draw();
  }

  private draw() {
    const { pin, sun, times, map, svg } = this;
    svg.replaceChildren();
    if (!pin || !sun) return;

    // Length in metres ≈ 38% of the shorter screen side at the pin.
    const canvas = map.getCanvas();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const mPerPx = (EARTH_CIRCUMFERENCE * Math.cos((pin[1] * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
    const len = mPerPx * Math.min(w, h) * 0.38;
    const origin = map.project(pin);

    const ray = (bearing: number, metres: number, cls: string, label: string) => {
      const end = map.project(destination(pin, bearing, metres));
      // At steep pitch a far point can project behind the camera or off to
      // infinity; clamp the drawn segment to a sane length on screen.
      let dx = end.x - origin.x;
      let dy = end.y - origin.y;
      const d = Math.hypot(dx, dy);
      const maxD = Math.max(w, h);
      if (!Number.isFinite(d) || d < 1) return;
      if (d > maxD) {
        dx = (dx / d) * maxD;
        dy = (dy / d) * maxD;
      }
      const x2 = origin.x + dx;
      const y2 = origin.y + dy;
      const g = el("g", { class: `ray ${cls}` });
      g.append(
        el("line", { class: "halo", x1: origin.x, y1: origin.y, x2, y2 }),
        el("line", { class: "stroke", x1: origin.x, y1: origin.y, x2, y2 }),
      );
      if (cls === "now") g.append(el("circle", { class: "sun", cx: x2, cy: y2, r: 9 }));
      if (label) {
        // Put the label just past the end of the line, on the far side.
        const ux = dx / Math.hypot(dx, dy);
        const uy = dy / Math.hypot(dx, dy);
        const pad = cls === "now" ? 16 : 8;
        const t = el("text", {
          x: x2 + ux * pad,
          y: y2 + uy * pad,
          "text-anchor": ux > 0.35 ? "start" : ux < -0.35 ? "end" : "middle",
          "dominant-baseline": uy > 0.35 ? "hanging" : uy < -0.35 ? "auto" : "middle",
        });
        t.textContent = label;
        g.append(t);
      }
      svg.append(g);
    };

    if (times?.sunriseAzimuth != null) ray(times.sunriseAzimuth, len, "rise", this.labels.sunrise);
    if (times?.sunsetAzimuth != null) ray(times.sunsetAzimuth, len, "set", this.labels.sunset);
    if (sun.altitude > -0.5) {
      // Shorter as the sun climbs: the line reads as "how low is the sun".
      const k = 0.45 + 0.55 * Math.cos((sun.altitude * Math.PI) / 180);
      ray(sun.azimuth, len * k, "now", this.labels.sun);
    }
  }
}

function el(tag: string, attrs: Record<string, string | number>) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** Great-circle destination from [lon, lat] along a bearing (deg) for d metres. */
function destination([lon, lat]: [number, number], bearing: number, d: number): [number, number] {
  const R = 6_371_008.8;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;
  const θ = (bearing * Math.PI) / 180;
  const δ = d / R;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return [(λ2 * 180) / Math.PI, (φ2 * 180) / Math.PI];
}
