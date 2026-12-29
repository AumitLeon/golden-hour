import { instantFor, zoneAbbrev, zoneOffsetSec } from "./time";

// Hourly weather from Open-Meteo (https://open-meteo.com): free, keyless,
// CORS-enabled. The forecast API covers ~3 months back to 16 days ahead;
// older dates fall back to the ERA5 reanalysis archive.

export interface HourWeather {
  /** UTC ms at the top of the hour. */
  time: number;
  cloudCover: number; // %
  cloudLow: number;
  cloudMid: number;
  cloudHigh: number;
  visibility: number | null; // m (forecast only)
  precipitation: number; // mm
  weatherCode: number;
  temperature: number; // °C
  /** W/m², mean over the preceding hour. */
  directRadiation: number | null;
  diffuseRadiation: number | null;
}

export interface WeatherDay {
  date: string;
  offsetSec: number;
  timezone: string;
  tzAbbrev: string;
  source: "forecast" | "archive";
  hours: HourWeather[];
}

const HOURLY = [
  "temperature_2m",
  "cloud_cover",
  "cloud_cover_low",
  "cloud_cover_mid",
  "cloud_cover_high",
  "visibility",
  "precipitation",
  "weather_code",
  "direct_radiation",
  "diffuse_radiation",
];

interface OpenMeteoResponse {
  utc_offset_seconds: number;
  timezone: string;
  timezone_abbreviation: string;
  hourly: Record<string, (number | null)[]>;
}

async function query(base: string, lat: number, lon: number, date: string): Promise<OpenMeteoResponse> {
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: HOURLY.join(","),
    timezone: "auto",
    timeformat: "unixtime",
    start_date: date,
    end_date: date,
  });
  const res = await fetch(`${base}?${params}`);
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  return res.json();
}

function parse(r: OpenMeteoResponse, date: string, source: WeatherDay["source"]): WeatherDay {
  // Open-Meteo reports a single offset that may belong to a different date
  // (DST); recompute it for local noon of the requested day from the zone.
  const noon = instantFor(date, 12 * 60, r.utc_offset_seconds);
  const offsetSec = zoneOffsetSec(r.timezone, noon) ?? r.utc_offset_seconds;
  const tzAbbrev = zoneAbbrev(r.timezone, noon) ?? r.timezone_abbreviation;
  const h = r.hourly;
  const col = (k: string) => h[k] ?? [];
  const hours: HourWeather[] = (h.time as number[]).map((t, i) => ({
    time: t * 1000,
    temperature: col("temperature_2m")[i] ?? NaN,
    cloudCover: col("cloud_cover")[i] ?? 0,
    cloudLow: col("cloud_cover_low")[i] ?? 0,
    cloudMid: col("cloud_cover_mid")[i] ?? 0,
    cloudHigh: col("cloud_cover_high")[i] ?? 0,
    visibility: col("visibility")[i] ?? null,
    precipitation: col("precipitation")[i] ?? 0,
    weatherCode: col("weather_code")[i] ?? 0,
    directRadiation: col("direct_radiation")[i] ?? null,
    diffuseRadiation: col("diffuse_radiation")[i] ?? null,
  }));
  return {
    date,
    offsetSec,
    timezone: r.timezone,
    tzAbbrev,
    source,
    hours,
  };
}

const cache = new Map<string, Promise<WeatherDay>>();

export function fetchWeather(lat: number, lon: number, date: string): Promise<WeatherDay> {
  // ~1 km grid is plenty: weather models are coarser than that.
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${date}`;
  let p = cache.get(key);
  if (!p) {
    p = query("https://api.open-meteo.com/v1/forecast", lat, lon, date)
      .then((r) => parse(r, date, "forecast"))
      .catch(() =>
        query("https://archive-api.open-meteo.com/v1/archive", lat, lon, date).then((r) =>
          parse(r, date, "archive"),
        ),
      );
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/** Weather at an arbitrary instant, linearly interpolated between hours. */
export function weatherAt(day: WeatherDay, instant: Date): HourWeather | null {
  const hs = day.hours;
  if (!hs.length) return null;
  const t = instant.getTime();
  // Radiation values are preceding-hour means: centre them on the half hour.
  const sample = (shift: number) => {
    const x = (t - hs[0].time + shift) / 3_600_000;
    const i = Math.max(0, Math.min(hs.length - 1, Math.floor(x)));
    const j = Math.min(hs.length - 1, i + 1);
    const f = Math.max(0, Math.min(1, x - i));
    return { a: hs[i], b: hs[j], f };
  };
  const { a, b, f } = sample(0);
  const lerp = (x: number, y: number) => x + (y - x) * f;
  const lerpN = (x: number | null, y: number | null) =>
    x == null || y == null ? (x ?? y) : lerp(x, y);
  const r = sample(30 * 60_000);
  const lerpR = (x: number | null, y: number | null) =>
    x == null || y == null ? (x ?? y) : x + (y - x) * r.f;
  return {
    time: t,
    temperature: lerp(a.temperature, b.temperature),
    cloudCover: lerp(a.cloudCover, b.cloudCover),
    cloudLow: lerp(a.cloudLow, b.cloudLow),
    cloudMid: lerp(a.cloudMid, b.cloudMid),
    cloudHigh: lerp(a.cloudHigh, b.cloudHigh),
    visibility: lerpN(a.visibility, b.visibility),
    precipitation: lerp(a.precipitation, b.precipitation),
    weatherCode: f < 0.5 ? a.weatherCode : b.weatherCode,
    directRadiation: lerpR(r.a.directRadiation, r.b.directRadiation),
    diffuseRadiation: lerpR(r.a.diffuseRadiation, r.b.diffuseRadiation),
  };
}

/** WMO weather interpretation codes -> short label. */
export function describeCode(code: number): string {
  if (code === 0) return "Clear";
  if (code === 1) return "Mostly clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "—";
}
