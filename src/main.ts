import "./style.css";
import { renderCompass } from "./compass";
import { reverseGeocode, searchPlaces, type Place } from "./geocode";
import { computeLight, css } from "./light";
import { MapView } from "./mapview";
import { ShadowLayer } from "./shadows";
import { SunLines } from "./sunlines";
import { PHASE_LABEL, dayTimes, phaseFor, sunPosition, type DayTimes, type SunPosition } from "./sun";
import { phaseGradient, renderCloudStrip, renderMarkers } from "./timeline";
import {
  addDays,
  fmtDateLong,
  fmtInstant,
  fmtMinutes,
  guessOffsetSec,
  instantFor,
  localDateString,
  localMinutes,
} from "./time";
import { describeCode, fetchWeather, weatherAt, type WeatherDay } from "./weather";

// ---------------------------------------------------------------------------
// State. Everything lives in memory and in the URL hash; there's no backend.

interface State {
  lat: number;
  lon: number;
  date: string; // local YYYY-MM-DD at the location
  minutes: number; // minutes past local midnight
  offsetSec: number;
  tzAbbrev: string;
  placeName: string;
  weather: WeatherDay | null;
  weatherStatus: "idle" | "loading" | "ok" | "error";
  useWeather: boolean;
  /** Until the user picks a time, keep "now" correct as the timezone resolves. */
  followNow: boolean;
}

// Yosemite Valley: big relief, famous light.
const DEFAULT = { lat: 37.7316, lon: -119.6034, zoom: 12.6 };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function parseHash(): Partial<State> & { zoom?: number } {
  // #lat,lon,zoomz,YYYY-MM-DD,HH:MM
  const parts = decodeURIComponent(location.hash.slice(1)).split(",");
  const out: Partial<State> & { zoom?: number } = {};
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (parts.length >= 2 && Number.isFinite(lat) && Number.isFinite(lon)) {
    out.lat = lat;
    out.lon = lon;
  }
  if (parts[2]?.endsWith("z")) out.zoom = Number(parts[2].slice(0, -1)) || undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(parts[3] ?? "")) out.date = parts[3];
  const t = parts[4]?.match(/^(\d{1,2}):(\d{2})$/);
  if (t) out.minutes = Number(t[1]) * 60 + Number(t[2]);
  return out;
}

const fromHash = parseHash();
const startLat = fromHash.lat ?? DEFAULT.lat;
const startLon = fromHash.lon ?? DEFAULT.lon;
const guessed = guessOffsetSec(startLon);
const now = new Date();

const state: State = {
  lat: startLat,
  lon: startLon,
  offsetSec: guessed,
  tzAbbrev: "",
  date: fromHash.date ?? localDateString(now, guessed),
  minutes: fromHash.minutes ?? roundTo5(localMinutes(now, guessed)),
  placeName: "",
  weather: null,
  weatherStatus: "idle",
  useWeather: true,
  followNow: fromHash.minutes == null && fromHash.date == null,
};

function roundTo5(m: number) {
  return Math.min(1435, Math.round(m / 5) * 5);
}

// ---------------------------------------------------------------------------
// Map + shadows

const view = new MapView({
  container: $("map"),
  center: [state.lon, state.lat],
  zoom: fromHash.zoom ?? DEFAULT.zoom,
});
const shadows = new ShadowLayer(view.map);
const sunLines = new SunLines(view.map, document.getElementById("sun-lines") as unknown as SVGSVGElement);
shadows.onStatus = (s) => setStatus("shadow", s);
shadows.onHint = (s) => setStatus("hint", s);

// Keep map controls clear of the timeline, whose height changes when it wraps.
const timelineEl = document.querySelector(".timeline") as HTMLElement;
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--timeline-h", `${timelineEl.offsetHeight}px`);
}).observe(timelineEl);

const statuses = new Map<string, string>();
function setStatus(key: string, msg: string) {
  if (msg) statuses.set(key, msg);
  else statuses.delete(key);
  $("status").textContent = [...statuses.values()].join(" · ");
}

// ---------------------------------------------------------------------------
// Rendering

let times: DayTimes | null = null;
let sun: SunPosition = { altitude: 0, azimuth: 0 };

function currentInstant() {
  return instantFor(state.date, state.minutes, state.offsetSec);
}

/** Things that change only with place/date: the day's timeline & key times. */
function renderDay() {
  times = dayTimes(state.date, state.offsetSec, state.lat, state.lon);
  $("track").style.background = phaseGradient(state.date, state.offsetSec, state.lat, state.lon);
  renderMarkers($("markers"), times, state.offsetSec);
  renderCloudStrip($("clouds"), state.useWeather ? state.weather : null);
  ($("date") as HTMLInputElement).value = state.date;
  $("date-long").textContent = fmtDateLong(state.date);
  renderTimes();
}

function renderTimes() {
  if (!times) return;
  const t = times;
  const o = state.offsetSec;
  const row = (label: string, from: Date | null, to: Date | null | undefined, cls: string) => {
    const li = document.createElement("li");
    li.className = cls;
    const range = to !== undefined ? `${fmtInstant(from, o)} – ${fmtInstant(to, o)}` : fmtInstant(from, o);
    li.innerHTML = `<span>${label}</span><span class="t">${range}</span>`;
    if (from) {
      li.tabIndex = 0;
      li.title = "Jump to this time";
      const jump = () => setMinutes(localMinutes(from, o), true);
      li.addEventListener("click", jump);
      li.addEventListener("keydown", (e) => e.key === "Enter" && jump());
    }
    return li;
  };
  const az = (a: number | null) => (a == null ? "" : ` · ${Math.round(a)}°`);
  const sunriseRow = row("Sunrise", t.sunrise, undefined, "rise");
  sunriseRow.querySelector(".t")!.textContent += az(t.sunriseAzimuth);
  const sunsetRow = row("Sunset", t.sunset, undefined, "set");
  sunsetRow.querySelector(".t")!.textContent += az(t.sunsetAzimuth);
  $("times").replaceChildren(
    row("Blue hour", t.dawn, t.blueEnd, "blue"),
    row("Golden hour", t.blueEnd, t.goldenEnd, "golden"),
    sunriseRow,
    row("Solar noon", t.solarNoon, undefined, "noon"),
    row("Golden hour", t.goldenStart, t.blueStart, "golden"),
    sunsetRow,
    row("Blue hour", t.blueStart, t.dusk, "blue"),
  );
}

/** Everything that depends on the instant: called on every slider move. */
function render(scrubbing = false) {
  const instant = currentInstant();
  sun = sunPosition(instant, state.lat, state.lon);
  const w = state.useWeather && state.weather ? weatherAt(state.weather, instant) : null;
  const light = computeLight(sun, w);

  // Colour grade over the whole map.
  const canvas = view.map.getCanvas();
  canvas.style.filter = `brightness(${light.brightness.toFixed(3)}) saturate(${light.saturation.toFixed(3)})`;
  $("grade").style.background = css(light.tint, light.tintAlpha);
  $("haze").style.opacity = light.haze.toFixed(3);
  $("rain").style.opacity = (light.rain * 0.7).toFixed(3);

  view.applyLight(sun, light);
  const buildingShade = shadows.enabled && shadows.buildingsEnabled && sun.altitude > -1;
  view.setBuildingShade(buildingShade ? light.shadowStrength : 0);
  drawSunLines();
  shadows.update(sun, scrubbing);

  // Info card
  $("clock").textContent = fmtMinutes(state.minutes);
  $("tz").textContent = state.tzAbbrev;
  const phase = phaseFor(sun.altitude);
  const ph = $("phase");
  ph.textContent = PHASE_LABEL[phase];
  ph.className = `phase ${phase}`;
  $("sun-alt").textContent = `${sun.altitude.toFixed(1)}°`;
  $("sun-az").textContent = `${Math.round(sun.azimuth)}° ${compassPoint(sun.azimuth)}`;
  $("direct").textContent = sun.altitude > -0.5 ? `${Math.round(light.directFraction * 100)}%` : "—";
  $("shadow-label").textContent = light.shadowLabel;
  renderCompass($("compass") as unknown as SVGSVGElement, sun, times);
  renderWeather(w);

  ($("slider") as HTMLInputElement).value = String(state.minutes);
  scheduleHash();
}

function drawSunLines() {
  const o = state.offsetSec;
  sunLines.set([state.lon, state.lat], sun, times, {
    sunrise: times?.sunrise ? `Sunrise ${fmtInstant(times.sunrise, o)}` : "",
    sunset: times?.sunset ? `Sunset ${fmtInstant(times.sunset, o)}` : "",
    sun: `${fmtMinutes(state.minutes)} · ${Math.round(sun.altitude)}°`,
  });
}

function renderWeather(w: ReturnType<typeof weatherAt>) {
  const src = $("wx-source");
  const dl = $("wx");
  if (!state.useWeather) {
    src.textContent = "· off (clear sky assumed)";
    dl.replaceChildren();
    return;
  }
  if (state.weatherStatus === "loading") {
    src.textContent = "· loading…";
  } else if (state.weatherStatus === "error" || !w) {
    src.textContent = "· unavailable (clear sky assumed)";
    dl.replaceChildren();
    return;
  } else {
    src.textContent = state.weather?.source === "archive" ? "· historical (ERA5)" : "· forecast";
  }
  if (!w) return;
  const rows: [string, string][] = [
    ["Sky", `${describeCode(w.weatherCode)} · ${Math.round(w.cloudCover)}%`],
    ["Cloud L/M/H", `${Math.round(w.cloudLow)} / ${Math.round(w.cloudMid)} / ${Math.round(w.cloudHigh)}%`],
  ];
  if (w.visibility != null) rows.push(["Visibility", fmtDistance(w.visibility)]);
  rows.push(["Precipitation", w.precipitation > 0.05 ? `${w.precipitation.toFixed(1)} mm/h` : "None"]);
  if (Number.isFinite(w.temperature)) {
    const f = (w.temperature * 9) / 5 + 32;
    rows.push(["Temperature", `${Math.round(w.temperature)}°C / ${Math.round(f)}°F`]);
  }
  dl.replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }),
  );
}

function fmtDistance(m: number) {
  return m >= 10_000 ? `${Math.round(m / 1000)} km` : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function compassPoint(az: number) {
  const pts = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return pts[Math.round(az / 22.5) % 16];
}

let frame = 0;
let frameScrubbing = true;
function requestRender(scrubbing = false) {
  frameScrubbing &&= scrubbing;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const s = frameScrubbing;
    frameScrubbing = true;
    render(s);
  });
}

// ---------------------------------------------------------------------------
// Actions

function setMinutes(m: number, userAction = false, scrubbing = false) {
  state.minutes = Math.max(0, Math.min(1435, m));
  if (userAction) state.followNow = false;
  requestRender(scrubbing);
}

function setDate(date: string, userAction = true) {
  if (userAction) state.followNow = false;
  state.date = date;
  loadWeather();
  renderDay();
  requestRender();
}

function setLocation(lat: number, lon: number, name?: string) {
  state.lat = lat;
  state.lon = lon;
  view.setPin([lon, lat]);
  state.placeName = name ?? "";
  $("place").textContent = name ?? `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  if (!name) {
    reverseGeocode(lat, lon).then((n) => {
      if (n && state.lat === lat && state.lon === lon) {
        state.placeName = n;
        $("place").textContent = n;
      }
    });
  }
  loadWeather();
  renderDay();
  requestRender();
}

let weatherReq = 0;
async function loadWeather() {
  const id = ++weatherReq;
  const { lat, lon, date } = state;
  state.weatherStatus = "loading";
  setStatus("wx", "Loading weather…");
  try {
    const wx = await fetchWeather(lat, lon, date);
    if (id !== weatherReq) return;
    state.weather = wx;
    state.weatherStatus = "ok";
    state.tzAbbrev = wx.tzAbbrev;
    if (wx.offsetSec !== state.offsetSec) {
      const wasFollowing = state.followNow;
      state.offsetSec = wx.offsetSec;
      if (wasFollowing) {
        // The guessed timezone was off: re-derive "now" for the real one.
        const real = localDateString(new Date(), wx.offsetSec);
        state.minutes = roundTo5(localMinutes(new Date(), wx.offsetSec));
        if (real !== state.date) {
          state.date = real;
          loadWeather();
        }
      }
    }
  } catch (e) {
    if (id !== weatherReq) return;
    console.warn("weather", e);
    state.weather = null;
    state.weatherStatus = "error";
  }
  setStatus("wx", "");
  renderDay();
  requestRender();
}

function goNow() {
  const n = new Date();
  state.followNow = true;
  const d = localDateString(n, state.offsetSec);
  state.minutes = roundTo5(localMinutes(n, state.offsetSec));
  if (d !== state.date) setDate(d, false);
  else requestRender();
}

// Play: sweep the day in 5-minute steps.
let playTimer = 0;
function togglePlay(force?: boolean) {
  const on = force ?? !playTimer;
  const btn = $("play");
  if (on && !playTimer) {
    state.followNow = false;
    playTimer = window.setInterval(() => {
      if (state.minutes >= 1435) return togglePlay(false);
      setMinutes(state.minutes + 5, false, true);
    }, 70);
    btn.textContent = "❚❚";
    btn.setAttribute("aria-label", "Pause");
  } else if (!on && playTimer) {
    clearInterval(playTimer);
    playTimer = 0;
    btn.textContent = "▶";
    btn.setAttribute("aria-label", "Play");
  }
}

// URL hash, so a planned shot is a shareable/bookmarkable link.
let hashTimer = 0;
function scheduleHash() {
  clearTimeout(hashTimer);
  hashTimer = window.setTimeout(() => {
    const z = view.map.getZoom().toFixed(2);
    const h = `#${state.lat.toFixed(5)},${state.lon.toFixed(5)},${z}z,${state.date},${fmtMinutes(state.minutes)}`;
    history.replaceState(null, "", h);
  }, 300);
}

// ---------------------------------------------------------------------------
// Wiring

const slider = $("slider") as HTMLInputElement;
slider.addEventListener("input", () => {
  togglePlay(false);
  setMinutes(Number(slider.value), true, true);
});

$("prev-day").addEventListener("click", () => setDate(addDays(state.date, -1)));
$("next-day").addEventListener("click", () => setDate(addDays(state.date, 1)));
($("date") as HTMLInputElement).addEventListener("change", (e) => {
  const v = (e.target as HTMLInputElement).value;
  if (v) setDate(v);
});
$("now").addEventListener("click", goNow);
$("play").addEventListener("click", () => {
  if (!playTimer && state.minutes >= 1435) state.minutes = 0;
  togglePlay();
});

($("t-shadows") as HTMLInputElement).addEventListener("change", (e) => {
  shadows.setEnabled((e.target as HTMLInputElement).checked);
  requestRender();
});
($("t-buildings") as HTMLInputElement).addEventListener("change", (e) => {
  shadows.setBuildingsEnabled((e.target as HTMLInputElement).checked);
  requestRender();
});
($("t-weather") as HTMLInputElement).addEventListener("change", (e) => {
  state.useWeather = (e.target as HTMLInputElement).checked;
  renderDay();
  requestRender();
});
($("t-3d") as HTMLInputElement).addEventListener("change", () => view.toggleTerrain());

$("collapse").addEventListener("click", () => {
  const collapsed = $("info").classList.toggle("collapsed");
  $("collapse").textContent = collapsed ? "+" : "–";
});

// Keyboard: ←/→ = 5 min, shift = 1 h, [ / ] = day, space = play.
window.addEventListener("keydown", (e) => {
  const tgt = e.target as HTMLElement;
  if (tgt.tagName === "INPUT" && tgt !== slider) return;
  if (tgt === slider && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.shiftKey) return;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const step = e.shiftKey ? 60 : 5;
    setMinutes(state.minutes + (e.key === "ArrowLeft" ? -step : step), true, true);
    e.preventDefault();
  } else if (e.key === "[") setDate(addDays(state.date, -1));
  else if (e.key === "]") setDate(addDays(state.date, 1));
  else if (e.key === " " && tgt.tagName !== "BUTTON") {
    togglePlay();
    e.preventDefault();
  }
});

// Search
const results = $("results") as HTMLUListElement;
$("search-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = ($("search") as HTMLInputElement).value.trim();
  if (!q) return;
  setStatus("search", "Searching…");
  try {
    const places = await searchPlaces(q);
    showResults(places);
  } catch (err) {
    showResults([]);
    console.warn(err);
  } finally {
    setStatus("search", "");
  }
});

function showResults(places: Place[]) {
  results.replaceChildren();
  if (!places.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No matches";
    results.append(li);
  }
  if (places.length === 1 && /^-?\d/.test(places[0].name)) {
    results.hidden = true;
    return goTo(places[0]);
  }
  for (const p of places) {
    const li = document.createElement("li");
    li.tabIndex = 0;
    li.textContent = p.name;
    const pick = () => {
      results.hidden = true;
      goTo(p);
    };
    li.addEventListener("click", pick);
    li.addEventListener("keydown", (e) => e.key === "Enter" && pick());
    results.append(li);
  }
  results.hidden = false;
}

function goTo(p: Place) {
  setLocation(p.lat, p.lon, p.name || undefined);
  if (p.bbox && p.bbox[2] - p.bbox[0] > 0.05) {
    view.map.fitBounds(p.bbox, { padding: 80, pitch: view.map.getPitch(), maxZoom: 14, duration: 2000 });
  } else {
    view.map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(view.map.getZoom(), 14), duration: 2000 });
  }
}

document.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest(".search")) results.hidden = true;
});

$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return;
  setStatus("geo", "Locating…");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setStatus("geo", "");
      goTo({ name: "", lat: pos.coords.latitude, lon: pos.coords.longitude });
    },
    () => setStatus("geo", ""),
    { enableHighAccuracy: true, timeout: 10_000 },
  );
});

// Click the map to move the pin (where weather & sun lines are computed).
view.map.on("click", (e) => setLocation(e.lngLat.lat, e.lngLat.lng));
// Vector tiles (and so building footprints) finish loading after the move.
view.map.on("idle", () => shadows.refreshBuildings());
view.map.on("moveend", () => {
  shadows.update(sun);
  drawSunLines();
  scheduleHash();
});

view.whenReady().then(() => {
  setLocation(state.lat, state.lon);
});

// Re-sync "now" every minute while following it.
setInterval(() => {
  if (state.followNow && !playTimer) goNow();
}, 60_000);

const rev = import.meta.env.VITE_BUILD_REV;
if (rev) console.info(`golden-hour ${rev}`);

// Dev-only handle for poking at the map from the console.
if (import.meta.env.DEV) (window as unknown as { __gh: unknown }).__gh = { map: view.map, shadows };
