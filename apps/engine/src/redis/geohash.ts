/**
 * Positions as 52-bit numbers: 26 bits of latitude and 26 of longitude, interleaved, so that
 * nearby places mostly get nearby numbers and a sorted set can be searched by area.
 */
export interface Position {
  longitude: number;
  latitude: number;
}

export type Shape = { metersPerUnit: number } & (
  | { kind: 'circle'; radius: number }
  | { kind: 'box'; width: number; height: number }
);

interface Range {
  min: number;
  max: number;
}

interface Cell {
  bits: bigint;
  /** Bits per coordinate. */
  step: number;
}

const FULL_STEP = 26;
const EARTH_RADIUS_METERS = 6372797.560856;
const MERCATOR_MAX = 20037726.37;
export const LONGITUDE: Range = { min: -180, max: 180 };
export const LATITUDE: Range = { min: -85.05112878, max: 85.05112878 };
/** GEOHASH prints standard geohashes, which reach up to the poles. */
const FULL_LATITUDE: Range = { min: -90, max: 90 };
const EVEN_BITS = 0x5555555555555555n;
const ODD_BITS = 0xaaaaaaaaaaaaaaaan;

const radians = (degrees: number): number => degrees * (Math.PI / 180);
const degrees = (angle: number): number => angle / (Math.PI / 180);

function encodeCell({ longitude, latitude }: Position, step: number, latitudes = LATITUDE): Cell {
  const cells = 2 ** step;
  const y = Math.floor(((latitude - latitudes.min) / (latitudes.max - latitudes.min)) * cells);
  const x = Math.floor(((longitude - LONGITUDE.min) / (LONGITUDE.max - LONGITUDE.min)) * cells);
  let bits = 0n;
  // At the very edge a coordinate needs one bit more than `step`.
  for (let i = step; i >= 0; i--) {
    bits = (bits << 2n) | (BigInt(Math.floor(x / 2 ** i) % 2) << 1n) | BigInt(Math.floor(y / 2 ** i) % 2);
  }
  return { bits, step };
}

function areaOf({ bits, step }: Cell): { longitude: Range; latitude: Range } {
  let x = 0;
  let y = 0;
  for (let i = 31; i >= 0; i--) {
    const pair = Number((bits >> BigInt(2 * i)) & 3n);
    y = y * 2 + (pair & 1);
    x = x * 2 + (pair >> 1);
  }
  const part = (index: number, { min, max }: Range): Range => ({
    min: min + (index / 2 ** step) * (max - min),
    max: min + ((index + 1) / 2 ** step) * (max - min)
  });
  return { longitude: part(x, LONGITUDE), latitude: part(y, LATITUDE) };
}

export const scoreOf = (position: Position): number => Number(encodeCell(position, FULL_STEP).bits);

/** C's cast of a double to an unsigned 64-bit integer, for scores that were not made by GEOADD. */
function toBits(score: number): bigint {
  if (score >= 2 ** 64) return 0n;
  if (score < -(2 ** 63)) return 1n << 63n;
  return BigInt.asUintN(64, BigInt(Math.trunc(score)));
}

export function positionOf(score: number): Position {
  const { longitude, latitude } = areaOf({ bits: toBits(score), step: FULL_STEP });
  const middle = (range: Range, { min, max }: Range) => Math.min(max, Math.max(min, (range.min + range.max) / 2));
  return { longitude: middle(longitude, LONGITUDE), latitude: middle(latitude, LATITUDE) };
}

const ALPHABET = '0123456789bcdefghjkmnpqrstuvwxyz';

/** The usual text form. Redis has 52 bits for 55, so the last character is always 0. */
export function geohashText(position: Position): string {
  const { bits } = encodeCell(position, FULL_STEP, FULL_LATITUDE);
  const characters = Array.from({ length: 10 }, (_, i) => ALPHABET[Number((bits >> BigInt(47 - i * 5)) & 31n)]);
  return `${characters.join('')}0`;
}

const latitudeDistance = (a: number, b: number): number => EARTH_RADIUS_METERS * Math.abs(radians(b) - radians(a));

/** Great circle distance in meters. */
export function distanceBetween(a: Position, b: Position): number {
  const v = Math.sin((radians(b.longitude) - radians(a.longitude)) / 2);
  if (v === 0) return latitudeDistance(a.latitude, b.latitude);
  const [from, to] = [radians(a.latitude), radians(b.latitude)];
  const u = Math.sin((to - from) / 2);
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(u * u + Math.cos(from) * Math.cos(to) * v * v));
}

/** Distance from the center, or null when the point is outside the shape. */
export function distanceInside(shape: Shape, center: Position, point: Position): number | null {
  if (shape.kind === 'circle') {
    const distance = distanceBetween(center, point);
    return distance > shape.radius * shape.metersPerUnit ? null : distance;
  }
  if (latitudeDistance(point.latitude, center.latitude) > (shape.height * shape.metersPerUnit) / 2) return null;
  const sideways = distanceBetween(point, { longitude: center.longitude, latitude: point.latitude });
  return sideways > (shape.width * shape.metersPerUnit) / 2 ? null : distanceBetween(center, point);
}

/** Cells this small still cover the whole search area with their eight neighbours. */
function stepFor(meters: number, latitude: number): number {
  if (meters === 0) return FULL_STEP;
  let step = 1;
  for (; meters < MERCATOR_MAX; meters *= 2) step++;
  step -= 2;
  if (Math.abs(latitude) > 66) step--;
  if (Math.abs(latitude) > 80) step--;
  return Math.min(FULL_STEP, Math.max(1, step));
}

function move({ bits, step }: Cell, east: number, north: number): Cell {
  const shift = BigInt(64 - step * 2);
  const [xMask, yMask] = [ODD_BITS >> shift, EVEN_BITS >> shift];
  // Filling the other coordinate's bits lets a carry pass over them.
  const shifted = (own: bigint, others: bigint, by: number): bigint => {
    if (by === 0) return own;
    const moved = by > 0 ? own + (others + 1n) : (own | others) - (others + 1n);
    return BigInt.asUintN(64, moved);
  };
  const x = shifted(bits & ODD_BITS, yMask, east);
  const y = shifted(bits & EVEN_BITS, xMask, north);
  return { bits: (east === 0 ? x : x & xMask) | (north === 0 ? y : y & yMask), step };
}

const NEIGHBOURS = [
  [0, 0],
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1]
] as const;

/** Score ranges `[min, max)` that together hold everything inside the shape, in Redis' search order. */
export function rangesCovering(shape: Shape, center: Position): Range[] {
  const half = (size: number) => (shape.kind === 'circle' ? shape.radius : size / 2);
  const width = half(shape.kind === 'box' ? shape.width : 0);
  const height = half(shape.kind === 'box' ? shape.height : 0);
  const reach = shape.kind === 'circle' ? shape.radius : Math.sqrt(width * width + height * height);

  const up = degrees((height * shape.metersPerUnit) / EARTH_RADIUS_METERS);
  const edge = radians(center.latitude + (center.latitude < 0 ? -up : up));
  const sideways = degrees((width * shape.metersPerUnit) / EARTH_RADIUS_METERS / Math.cos(edge));
  const west = center.longitude - sideways;
  const east = center.longitude + sideways;
  const south = center.latitude - up;
  const north = center.latitude + up;

  let step = stepFor(reach * shape.metersPerUnit, center.latitude);
  let home = encodeCell(center, step);
  const tooSmall =
    areaOf(move(home, 0, 1)).latitude.max < north ||
    areaOf(move(home, 0, -1)).latitude.min > south ||
    areaOf(move(home, 1, 0)).longitude.max < east ||
    areaOf(move(home, -1, 0)).longitude.min > west;
  if (step > 1 && tooSmall) home = encodeCell(center, --step);

  const area = areaOf(home);
  const needless = (dx: number, dy: number): boolean =>
    step >= 2 &&
    ((dy < 0 && area.latitude.min < south) ||
      (dy > 0 && area.latitude.max > north) ||
      (dx < 0 && area.longitude.min < west) ||
      (dx > 0 && area.longitude.max > east));

  const out: Range[] = [];
  let previous = 0;
  const cells = NEIGHBOURS.map(([dx, dy]) => (needless(dx, dy) ? null : move(home, dx, dy)));
  cells.forEach((cell, i) => {
    if (!cell) return;
    // On a huge radius neighbours coincide. Like Redis, only compare with the last one searched.
    if (previous > 0 && cell.bits === cells[previous]!.bits) return;
    const align = BigInt(52 - step * 2);
    out.push({ min: Number(cell.bits << align), max: Number((cell.bits + 1n) << align) });
    previous = i;
  });
  return out;
}
