// Turns "where is the sun" + "what is the sky doing" into rendering
// parameters. The key physical quantity is the *direct fraction*: how much
// of the light arriving at the ground comes straight from the sun's disk
// (hard shadows, warm low-angle light) versus scattered by cloud and sky
// (soft, shadowless, cooler light).

import type { SunPosition } from "./sun";
import type { HourWeather } from "./weather";

export type RGB = [number, number, number];

export interface Light {
  /** 0..1, share of ground illumination that is direct sunlight. */
  directFraction: number;
  /** 0..1, how dark and crisp cast shadows render. */
  shadowStrength: number;
  /** Map-wide colour grade. */
  tint: RGB;
  tintAlpha: number;
  brightness: number;
  saturation: number;
  /** Grey haze laid over the map for overcast/fog. */
  haze: number;
  skyColor: string;
  horizonColor: string;
  fogColor: string;
  fogGroundBlend: number;
  /** Building light (MapLibre `light`). */
  lightColor: string;
  lightIntensity: number;
  hillshadeExaggeration: number;
  hillshadeHighlight: string;
  rain: number;
  /** Plain-language summary for the info card. */
  shadowLabel: string;
}

interface Key {
  alt: number;
  tint: RGB;
  alpha: number;
  bright: number;
  sat: number;
  sky: RGB;
  horizon: RGB;
}

// Keyframes by sun altitude, tuned by eye against real twilight/golden light.
const KEYS: Key[] = [
  { alt: -18, tint: [14, 20, 52], alpha: 0.8, bright: 0.4, sat: 0.5, sky: [6, 9, 24], horizon: [14, 20, 46] },
  { alt: -10, tint: [36, 52, 125], alpha: 0.68, bright: 0.55, sat: 0.65, sky: [16, 28, 70], horizon: [52, 64, 120] },
  { alt: -5, tint: [75, 105, 200], alpha: 0.5, bright: 0.72, sat: 0.8, sky: [38, 70, 150], horizon: [170, 130, 170] },
  { alt: -1, tint: [235, 135, 110], alpha: 0.34, bright: 0.86, sat: 1.0, sky: [70, 110, 180], horizon: [250, 150, 100] },
  { alt: 3, tint: [255, 170, 100], alpha: 0.3, bright: 0.98, sat: 1.12, sky: [100, 150, 210], horizon: [255, 190, 130] },
  { alt: 8, tint: [255, 210, 150], alpha: 0.16, bright: 1.02, sat: 1.08, sky: [110, 170, 230], horizon: [240, 220, 190] },
  { alt: 20, tint: [255, 245, 225], alpha: 0.04, bright: 1.04, sat: 1.02, sky: [90, 160, 235], horizon: [200, 225, 245] },
  { alt: 90, tint: [255, 255, 255], alpha: 0, bright: 1.04, sat: 1.0, sky: [70, 145, 235], horizon: [190, 220, 245] },
];

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixRGB = (a: RGB, b: RGB, t: number): RGB => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
export const css = (c: RGB, a = 1) =>
  a >= 1
    ? `rgb(${c.map((v) => Math.round(v)).join(",")})`
    : `rgba(${c.map((v) => Math.round(v)).join(",")},${a.toFixed(3)})`;

function keyAt(alt: number): Key {
  if (alt <= KEYS[0].alt) return KEYS[0];
  for (let i = 1; i < KEYS.length; i++) {
    const b = KEYS[i];
    if (alt <= b.alt) {
      const a = KEYS[i - 1];
      const t = (alt - a.alt) / (b.alt - a.alt);
      return {
        alt,
        tint: mixRGB(a.tint, b.tint, t),
        alpha: mix(a.alpha, b.alpha, t),
        bright: mix(a.bright, b.bright, t),
        sat: mix(a.sat, b.sat, t),
        sky: mixRGB(a.sky, b.sky, t),
        horizon: mixRGB(a.horizon, b.horizon, t),
      };
    }
  }
  return KEYS[KEYS.length - 1];
}

/** Direct share of light, from measured radiation when the sun is high enough
 *  for it to be meaningful, else estimated from cloud layers. */
export function directFraction(sun: SunPosition, w: HourWeather | null): number {
  if (!w) return 1;
  // Low cloud blocks the sun almost completely; cirrus barely dims it.
  const cloudBlock = clamp01((w.cloudLow * 0.95 + w.cloudMid * 0.75 + w.cloudHigh * 0.3) / 100);
  let fromCloud = clamp01(1 - cloudBlock * 1.05);
  if (w.precipitation > 0.1) fromCloud *= 0.4;
  if (w.visibility != null && w.visibility < 2000) fromCloud *= w.visibility / 2000;

  const dir = w.directRadiation;
  const dif = w.diffuseRadiation;
  if (dir == null || dif == null || dir + dif < 5 || sun.altitude < 2) return fromCloud;
  // Even a perfectly clear sky is ~10-20% diffuse; rescale so clear ≈ 1.
  const fromRad = clamp01(dir / (dir + dif) / 0.82);
  const trust = smoothstep(2, 10, sun.altitude);
  return mix(fromCloud, fromRad, trust);
}

export function computeLight(sun: SunPosition, w: HourWeather | null): Light {
  const k = keyAt(sun.altitude);
  const direct = directFraction(sun, w);
  const overcast = 1 - direct;
  const day = smoothstep(-2, 3, sun.altitude);
  const fog = w?.visibility != null ? clamp01(1 - w.visibility / 8000) : 0;
  const rain = w ? clamp01(w.precipitation / 3) : 0;

  // Warm colour needs a visible sun; overcast golden hour is just dim and grey.
  const warmPart = smoothstep(-3, 0, sun.altitude);
  const tintAlpha = k.alpha * mix(1, 0.3 + 0.7 * direct, warmPart);
  const grey: RGB = [150, 155, 165];
  const tint = mixRGB(k.tint, grey, overcast * warmPart * 0.6);

  const brightness = k.bright * (1 - 0.2 * overcast * day) * (1 - 0.1 * rain);
  const saturation = k.sat * (1 - 0.4 * overcast * day) * (1 - 0.3 * fog);
  const haze = clamp01(0.22 * overcast * day + 0.5 * fog);

  const skyGrey = mixRGB(grey, [40, 44, 54], 1 - day);
  const sky = mixRGB(k.sky, skyGrey, overcast * 0.85);
  const horizon = mixRGB(k.horizon, skyGrey, overcast * 0.75);

  const shadowStrength = direct * smoothstep(-0.5, 3, sun.altitude);
  const lightColor = mixRGB([255, 255, 255], k.tint, Math.min(1, k.alpha * 2));

  let shadowLabel: string;
  if (sun.altitude < -0.5) shadowLabel = "No sun";
  else if (direct > 0.75) shadowLabel = sun.altitude < 10 ? "Long, hard shadows" : "Hard shadows";
  else if (direct > 0.45) shadowLabel = "Soft-edged shadows";
  else if (direct > 0.2) shadowLabel = "Faint shadows (diffuse)";
  else shadowLabel = "Shadowless, flat light";

  return {
    directFraction: direct,
    shadowStrength,
    tint,
    tintAlpha,
    brightness,
    saturation,
    haze,
    skyColor: css(sky),
    horizonColor: css(horizon),
    fogColor: css(mixRGB(horizon, [200, 200, 205], fog)),
    fogGroundBlend: 0.5 + 0.45 * fog,
    lightColor: css(lightColor),
    lightIntensity: 0.15 + 0.45 * shadowStrength,
    hillshadeExaggeration: 0.1 + 0.42 * shadowStrength + 0.06 * day,
    hillshadeHighlight: css(mixRGB([255, 255, 255], k.tint, 0.5), 0.15 + 0.35 * shadowStrength),
    rain,
    shadowLabel,
  };
}
