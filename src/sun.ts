import * as SunCalc from "suncalc";
import { MINUTES_PER_DAY, instantFor } from "./time";

export interface SunPosition {
  /** Apparent altitude above the horizon in degrees, refraction included. */
  altitude: number;
  /** Compass bearing in degrees: 0 = north, 90 = east. */
  azimuth: number;
}

// SunCalc v2 already works in degrees, north-based azimuth, and applies
// atmospheric refraction to the altitude.
export function sunPosition(instant: Date, lat: number, lon: number): SunPosition {
  const p = SunCalc.getPosition(instant, lat, lon);
  return { altitude: p.altitude, azimuth: ((p.azimuth % 360) + 360) % 360 };
}

export type LightPhase = "night" | "astronomical" | "nautical" | "blue" | "golden" | "day";

/** The photographer's names for the light, by sun altitude. */
export function phaseFor(altitude: number): LightPhase {
  if (altitude < -18) return "night";
  if (altitude < -12) return "astronomical";
  if (altitude < -6) return "nautical";
  if (altitude < -4) return "blue";
  if (altitude < 6) return "golden";
  return "day";
}

export const PHASE_LABEL: Record<LightPhase, string> = {
  night: "Night",
  astronomical: "Astronomical twilight",
  nautical: "Nautical twilight",
  blue: "Blue hour",
  golden: "Golden hour",
  day: "Daylight",
};

export const PHASE_COLOR: Record<LightPhase, string> = {
  night: "#0b1026",
  astronomical: "#16204a",
  nautical: "#26407a",
  blue: "#3f6fc4",
  golden: "#f2a654",
  day: "#bfe0ff",
};

/** Key times of the local civil day. `null` when it doesn't happen
 *  (polar day/night, or e.g. no blue hour in high-latitude summer). */
export interface DayTimes {
  dawn: Date | null; // civil dawn, -6°
  blueEnd: Date | null; // morning blue hour ends, -4°
  sunrise: Date | null;
  goldenEnd: Date | null; // morning golden hour ends, +6°
  solarNoon: Date;
  goldenStart: Date | null; // evening golden hour starts, +6°
  sunset: Date | null;
  blueStart: Date | null; // evening blue hour starts, -4°
  dusk: Date | null; // civil dusk, -6°
  sunriseAzimuth: number | null;
  sunsetAzimuth: number | null;
}

let registered = false;
function registerBlueHour() {
  if (registered) return;
  // -4° is the conventional boundary between blue hour and golden hour.
  SunCalc.addTime(-4, "blueHourMorningEnd", "blueHourEveningStart");
  registered = true;
}

export function dayTimes(date: string, offsetSec: number, lat: number, lon: number): DayTimes {
  registerBlueHour();
  const noonish = instantFor(date, MINUTES_PER_DAY / 2, offsetSec);
  const t = SunCalc.getTimes(noonish, lat, lon, 0, offsetSec / 60);
  const d = (k: string) => (t[k] instanceof Date ? (t[k] as Date) : null);
  const azAt = (x: Date | null) => (x ? sunPosition(x, lat, lon).azimuth : null);
  return {
    dawn: d("dawn"),
    blueEnd: d("blueHourMorningEnd"),
    sunrise: d("sunrise"),
    goldenEnd: d("goldenHourEnd"),
    solarNoon: t.solarNoon,
    goldenStart: d("goldenHour"),
    sunset: d("sunset"),
    blueStart: d("blueHourEveningStart"),
    dusk: d("dusk"),
    sunriseAzimuth: azAt(d("sunrise")),
    sunsetAzimuth: azAt(d("sunset")),
  };
}
