export const EARTH_CIRCUMFERENCE = 40_075_016.686;

/** Building footprints, flattened into typed arrays so they cross to the
 *  worker cheaply. Polygon i owns the rings whose ringPoly entry is i. */
export interface BuildingData {
  key: string;
  /** lon,lat pairs for every ring vertex, back to back. */
  coords: Float64Array;
  /** Index (in vertices, not numbers) where each ring starts; one extra
   *  trailing entry marks the end of the last ring. */
  ringStarts: Uint32Array;
  /** Polygon index of each ring. Rings of one polygon are contiguous. */
  ringPoly: Uint32Array;
  /** Height in metres above ground, per polygon. */
  heights: Float32Array;
}

export interface ShadowRequest {
  id: number;
  /** Output zoom and the inclusive tile range to output. */
  z: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Extra tiles loaded around the range so off-screen ridges still cast. */
  margin: number;
  lat: number;
  sunAltitude: number;
  sunAzimuth: number;
  /** 1 = every pixel; 2 = every other pixel (fast preview while scrubbing). */
  stride: 1 | 2;
  /** Set when buildings should cast. The data itself is only attached when
   *  the worker doesn't have this key yet, so scrubbing time stays cheap. */
  buildingsKey?: string;
  buildings?: BuildingData;
}

export interface ShadowResult {
  id: number;
  bitmap: ImageBitmap;
  z: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  buildingCount: number;
  /** Building set the per-building values below refer to. */
  buildingsKey?: string;
  /** Sunlit fraction of each building's roof (index = polygon), NaN when
   *  the roof is outside the output area. Drives the 3D block shading. */
  buildingLit?: Float32Array;
  ms: { fetch: number; march: number };
}
