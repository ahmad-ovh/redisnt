import type { RespValue } from '../resp/codec.js';
/**
 * Redis strings are bytes, not text. Inside the engine every key, value and argument is a
 * "byte string": a JS string whose characters are all in 0..255, one per byte. That keeps
 * lengths, ranges and comparisons byte-exact and still lets strings be Map keys.
 *
 * Text only exists at the edges: the web UI and the readable tooltips on Minecraft items.
 */
const encoder = new TextEncoder();
const lenientDecoder = new TextDecoder('utf-8');

const isAscii = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) return false;
  return true;
};

export function toBytes(text: string): string {
  if (isAscii(text)) return text;
  return fromUint8(encoder.encode(text));
}

export function toText(bytes: string): string {
  if (isAscii(bytes)) return bytes;
  return lenientDecoder.decode(toUint8(bytes));
}

export function toUint8(bytes: string): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i);
  return out;
}

export function fromUint8(data: Uint8Array): string {
  let out = '';
  // Spread in slices: one call with a huge argument list overflows the stack.
  for (let i = 0; i < data.length; i += 8192) out += String.fromCharCode(...data.subarray(i, i + 8192));
  return out;
}

/** Byte order, which is what Redis uses for lexicographic ranges and tie-breaking. */
export function compareBytes(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A reply as JSON can carry it: readable text, and only the numbers JavaScript cannot hold exactly become strings. */
export function toJson(reply: RespValue): unknown {
  const { value } = reply;
  if (typeof value === 'string') return { ...reply, value: toText(value) };
  if (typeof value === 'bigint') return { ...reply, value: Number.isSafeInteger(Number(value)) ? Number(value) : String(value) };
  if (typeof value === 'number') return { ...reply, value: Number.isFinite(value) ? value : String(value) };
  if (!Array.isArray(value)) return reply;
  // Maps and sets are plain lists, as RESP2 sends them.
  return { kind: 'array', value: (value as Array<RespValue | [RespValue, RespValue]>).flat().map(toJson) };
}
