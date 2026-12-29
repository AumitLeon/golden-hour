// Address / place search via OpenStreetMap Nominatim. Free and keyless, but
// its usage policy allows at most ~1 request/second, so we only query on
// submit, never per keystroke.

export interface Place {
  name: string;
  lat: number;
  lon: number;
  /** [west, south, east, north] */
  bbox?: [number, number, number, number];
}

export async function searchPlaces(q: string): Promise<Place[]> {
  const coords = parseCoords(q);
  if (coords) return [{ name: q.trim(), ...coords }];
  const params = new URLSearchParams({ q, format: "jsonv2", limit: "6" });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  const rows: {
    display_name: string;
    lat: string;
    lon: string;
    boundingbox?: [string, string, string, string];
  }[] = await res.json();
  return rows.map((r) => ({
    name: r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
    bbox: r.boundingbox
      ? [Number(r.boundingbox[2]), Number(r.boundingbox[0]), Number(r.boundingbox[3]), Number(r.boundingbox[1])]
      : undefined,
  }));
}

/** Accept "37.74, -119.59" style input directly. */
function parseCoords(q: string): { lat: number; lon: number } | null {
  const m = q.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

export async function reverseGeocode(lat: number, lon: number): Promise<string | null> {
  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
    format: "jsonv2",
    zoom: "14",
  });
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`);
    if (!res.ok) return null;
    const r: { display_name?: string; name?: string } = await res.json();
    return r.display_name ?? null;
  } catch {
    return null;
  }
}
