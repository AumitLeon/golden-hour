import { PHASE_COLOR, phaseFor, sunPosition, type DayTimes } from "./sun";
import { MINUTES_PER_DAY, instantFor, localMinutes } from "./time";
import type { WeatherDay } from "./weather";

/** Paint the slider track with the day's light phases (night → blue →
 *  golden → day → golden → blue → night) for this place and date. */
export function phaseGradient(date: string, offsetSec: number, lat: number, lon: number): string {
  const stops: string[] = [];
  const step = 10;
  for (let m = 0; m <= MINUTES_PER_DAY; m += step) {
    const alt = sunPosition(instantFor(date, m, offsetSec), lat, lon).altitude;
    stops.push(`${PHASE_COLOR[phaseFor(alt)]} ${((m / MINUTES_PER_DAY) * 100).toFixed(2)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

/** One bar per hour: height = cloud cover, blue cap = precipitation. */
export function renderCloudStrip(el: HTMLElement, day: WeatherDay | null) {
  el.replaceChildren();
  if (!day) return;
  for (const h of day.hours) {
    const m = localMinutes(new Date(h.time), day.offsetSec);
    const bar = document.createElement("div");
    bar.className = "cloud-bar";
    bar.style.left = `${(m / MINUTES_PER_DAY) * 100}%`;
    bar.style.width = `${100 / 24}%`;
    bar.style.height = `${Math.max(4, h.cloudCover)}%`;
    if (h.precipitation > 0.1) bar.classList.add("wet");
    bar.title = `${String(Math.floor(m / 60)).padStart(2, "0")}:00 · cloud ${Math.round(h.cloudCover)}%${
      h.precipitation > 0 ? ` · ${h.precipitation.toFixed(1)} mm` : ""
    }`;
    el.appendChild(bar);
  }
}

/** Little sun / sunset glyphs above the track at key times. */
export function renderMarkers(el: HTMLElement, times: DayTimes, offsetSec: number) {
  el.replaceChildren();
  const add = (d: Date | null, label: string, cls: string) => {
    if (!d) return;
    const m = localMinutes(d, offsetSec);
    const mk = document.createElement("div");
    mk.className = `marker ${cls}`;
    mk.style.left = `${(m / MINUTES_PER_DAY) * 100}%`;
    mk.title = label;
    el.appendChild(mk);
  };
  add(times.sunrise, "Sunrise", "rise");
  add(times.solarNoon, "Solar noon", "noon");
  add(times.sunset, "Sunset", "set");
}
