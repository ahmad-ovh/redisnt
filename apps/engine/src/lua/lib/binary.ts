/** Conversions between numbers and byte strings, shared by `struct` and `cmsgpack`. */

const view = new DataView(new ArrayBuffer(8));

function readScratch(size: number, littleEndian: boolean): string {
  let bytes = '';
  for (let i = 0; i < size; i++) bytes += String.fromCharCode(view.getUint8(littleEndian ? size - 1 - i : i));
  return bytes;
}

function writeScratch(bytes: string, at: number, size: number, littleEndian: boolean): void {
  for (let i = 0; i < size; i++) view.setUint8(littleEndian ? size - 1 - i : i, bytes.charCodeAt(at + i));
}

/** Encodes the low `size` bytes of an integer, which wraps like a C cast. */
export function encodeInteger(value: bigint, size: number, littleEndian = false): string {
  // Sizes above eight only occur in `struct`, which fills the rest with zeros.
  const significant = Math.min(size, 8);
  view.setBigUint64(0, BigInt.asUintN(64, value) << BigInt(64 - significant * 8));
  const bytes = readScratch(significant, littleEndian);
  const padding = '\0'.repeat(size - significant);
  return littleEndian ? bytes + padding : padding + bytes;
}

export function decodeInteger(bytes: string, at: number, size: number, isSigned: boolean, littleEndian = false): number {
  const significant = Math.min(size, 8);
  let value = 0n;
  for (let i = 0; i < significant; i++) {
    const offset = littleEndian ? significant - 1 - i : size - significant + i;
    value = (value << 8n) | BigInt(bytes.charCodeAt(at + offset));
  }
  return Number(isSigned ? BigInt.asIntN(significant * 8, value) : value);
}

export function encodeFloat(n: number, size: 4 | 8, littleEndian = false): string {
  if (size === 4) view.setFloat32(0, n);
  else view.setFloat64(0, n);
  // NaN is negative on x86; see formatNonFinite.
  if (n !== n) view.setUint8(0, 0xff);
  return readScratch(size, littleEndian);
}

export function decodeFloat(bytes: string, at: number, size: 4 | 8, littleEndian = false): number {
  writeScratch(bytes, at, size, littleEndian);
  return size === 4 ? view.getFloat32(0) : view.getFloat64(0);
}
