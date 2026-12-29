import type { DayTimes, SunPosition } from "./sun";

/** Polar sky plot: zenith at the centre, horizon at the rim, north up. */
export function renderCompass(svg: SVGSVGElement, sun: SunPosition, times: DayTimes | null) {
  const R = 44;
  const pt = (az: number, alt: number) => {
    const r = (R * (90 - Math.max(-10, Math.min(90, alt)))) / 90;
    const a = (az * Math.PI) / 180;
    return [50 + r * Math.sin(a), 50 - r * Math.cos(a)];
  };
  const tick = (az: number | null | undefined, color: string) => {
    if (az == null) return "";
    const [x1, y1] = pt(az, 6);
    const [x2, y2] = pt(az, -6);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;
  };
  const [sx, sy] = pt(sun.azimuth, sun.altitude);
  const up = sun.altitude > -0.5;
  svg.innerHTML = `
    <circle cx="50" cy="50" r="${R}" class="c-ring"/>
    <circle cx="50" cy="50" r="${(R * 60) / 90}" class="c-ring faint"/>
    <circle cx="50" cy="50" r="${(R * 30) / 90}" class="c-ring faint"/>
    <text x="50" y="11" class="c-label">N</text>
    <text x="92" y="53" class="c-label">E</text>
    <text x="50" y="96" class="c-label">S</text>
    <text x="8" y="53" class="c-label">W</text>
    ${tick(times?.sunriseAzimuth, "#ffb347")}
    ${tick(times?.sunsetAzimuth, "#ff6b6b")}
    <line x1="50" y1="50" x2="${sx}" y2="${sy}" class="c-ray ${up ? "" : "down"}"/>
    <circle cx="${sx}" cy="${sy}" r="5.5" class="c-sun ${up ? "" : "down"}"/>
  `;
}
