export const EARTH_CIRCUMFERENCE = 40_075_016.686;

export interface ShadowRequest {
  id: number;
  /** DEM zoom and the inclusive tile range to output. */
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
}

export interface ShadowResult {
  id: number;
  bitmap: ImageBitmap;
  z: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  ms: { fetch: number; march: number };
}
