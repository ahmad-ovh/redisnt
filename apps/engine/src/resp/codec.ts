import { toBytes, toText } from '../redis/bytes.js';
import { formatDouble } from '../redis/numbers.js';

/** Wire protocol a connection speaks. Every connection starts on 2 and may upgrade with `HELLO 3`. */
export type RespVersion = 2 | 3;

export type RespValue =
  | { kind: 'simple'; value: string }
  | { kind: 'error'; value: string }
  | { kind: 'integer'; value: number | bigint }
  | { kind: 'bulk'; value: string | null }
  | { kind: 'array'; value: RespValue[] | null }
  // The kinds below only exist in RESP3. On a RESP2 connection they are sent as their older equivalent.
  | { kind: 'map'; value: Array<[RespValue, RespValue]> }
  | { kind: 'set'; value: RespValue[] }
  | { kind: 'push'; value: RespValue[] }
  /** `text` is for numbers Redis prints with other digits than usual. */
  | { kind: 'double'; value: number; text?: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'bignum'; value: string }
  | { kind: 'verbatim'; value: string };

export const RESP_OK: RespValue = { kind: 'simple', value: 'OK' };
export const RESP_PONG: RespValue = { kind: 'simple', value: 'PONG' };
export const RESP_QUEUED: RespValue = { kind: 'simple', value: 'QUEUED' };
export const RESP_NULL: RespValue = { kind: 'bulk', value: null };
export const RESP_NULL_ARRAY: RespValue = { kind: 'array', value: null };

export const respSimple = (value: string): RespValue => ({ kind: 'simple', value });
export const respError = (value: string): RespValue => ({ kind: 'error', value });
export const respInt = (value: number | bigint): RespValue => ({ kind: 'integer', value });
export const respBulk = (value: string | null): RespValue => ({ kind: 'bulk', value });
export const respArray = (value: RespValue[] | null): RespValue => ({ kind: 'array', value });
export const respBulks = (values: Iterable<string>): RespValue => respArray(Array.from(values, respBulk));
export const respMap = (value: Array<[RespValue, RespValue]>): RespValue => ({ kind: 'map', value });
export const respSet = (values: Iterable<string>): RespValue => ({ kind: 'set', value: Array.from(values, respBulk) });
export const respPush = (value: RespValue[]): RespValue => ({ kind: 'push', value });
export const respVerbatim = (value: string): RespValue => ({ kind: 'verbatim', value });
export const respDouble = (value: number): RespValue => ({ kind: 'double', value });

/** Encodes a reply as a byte string (see `redis/bytes.ts`), ready for `socket.write(x, 'latin1')`. */
export function encodeResp(val: RespValue, version: RespVersion = 2): string {
  const list = (prefix: string, items: RespValue[], count = items.length) =>
    `${prefix}${count}\r\n${items.map((item) => encodeResp(item, version)).join('')}`;
  switch (val.kind) {
    case 'simple':
      return `+${val.value}\r\n`;
    case 'error':
      return `-${val.value.replace(/[\r\n]+$/, '').replace(/[\r\n]/g, ' ')}\r\n`;
    case 'integer':
      return `:${val.value}\r\n`;
    case 'bulk':
      if (val.value === null) return version === 3 ? '_\r\n' : '$-1\r\n';
      return `$${val.value.length}\r\n${val.value}\r\n`;
    case 'array':
      if (val.value === null) return version === 3 ? '_\r\n' : '*-1\r\n';
      return list('*', val.value);
    case 'map':
      return list(version === 3 ? '%' : '*', val.value.flat(), val.value.length * (version === 3 ? 1 : 2));
    case 'set':
      return list(version === 3 ? '~' : '*', val.value);
    case 'push':
      return list(version === 3 ? '>' : '*', val.value);
    case 'double':
      return version === 3
        ? `,${val.text ?? formatDouble(val.value)}\r\n`
        : encodeResp(respBulk(val.text ?? formatDouble(val.value)));
    case 'boolean':
      return version === 3 ? `#${val.value ? 't' : 'f'}\r\n` : `:${val.value ? 1 : 0}\r\n`;
    case 'bignum':
      return version === 3 ? `(${val.value}\r\n` : encodeResp(respBulk(val.value));
    case 'verbatim':
      return version === 3 ? `=${val.value.length + 4}\r\ntxt:${val.value}\r\n` : encodeResp(respBulk(val.value));
  }
}

export function encodeRespCommand(args: string[]): string {
  return encodeResp(respBulks(args));
}

/** Formats a reply for the web terminal, the way `redis-cli` prints it. */
export function formatRespForHuman(val: RespValue, indent = ''): string {
  const list = (items: RespValue[], empty: string) =>
    items.length === 0
      ? empty
      : items.map((item, i) => `${indent}${i + 1}) ${formatRespForHuman(item, `${indent}   `)}`).join('\n');
  switch (val.kind) {
    case 'simple':
      return toText(val.value);
    case 'error':
      return `(error) ${toText(val.value)}`;
    case 'integer':
      return `(integer) ${val.value}`;
    case 'bulk':
      return val.value === null ? '(nil)' : `"${toText(val.value)}"`;
    case 'array':
      return val.value === null ? '(nil)' : list(val.value, '(empty array)');
    case 'map':
      return list(val.value.flat(), '(empty array)');
    case 'set':
    case 'push':
      return list(val.value, '(empty array)');
    case 'double':
      return `"${formatDouble(val.value)}"`;
    case 'boolean':
      return val.value ? '(true)' : '(false)';
    case 'bignum':
      return val.value;
    case 'verbatim':
      return toText(val.value);
  }
}

/**
 * Tokenizes human CLI input (supporting single/double quotes and backslash escapes)
 * into argv suitable for RESP2 command encoding.
 */
export function parseCliCommand(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaping) {
      if (ch === 'n') current += '\n';
      else if (ch === 't') current += '\t';
      else if (ch === 'r') current += '\r';
      else if (ch === 'x' && /^[0-9a-f]{2}$/i.test(input.slice(i + 1, i + 3))) {
        current += String.fromCharCode(parseInt(input.slice(i + 1, i + 3), 16));
        i += 2;
      } else current += ch;
      escaping = false;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      hasToken = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/[ \t\n\r\v\f]/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (quote !== null) {
    throw new Error('ERR unbalanced quotes in command');
  }
  if (hasToken) {
    args.push(current);
  }
  return args;
}

/**
 * Incremental binary-safe RESP2 stream parser for TCP sockets (redis-cli compatible).
 * Arguments come out as byte strings. Supports both RESP arrays (*N\r\n...) and inline commands (PING\r\n).
 */
export class RespStreamParser {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): string[][] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const commands: string[][] = [];

    while (this.buffer.length > 0) {
      const first = this.buffer[0];
      if (first === 0x2a /* '*' */) {
        const parsed = this.tryParseArray(0);
        if (!parsed) break;
        this.buffer = this.buffer.subarray(parsed.nextOffset);
        if (parsed.value.kind === 'array' && parsed.value.value) {
          const argv = parsed.value.value.map((item) => {
            if (item.kind === 'bulk' || item.kind === 'simple') return item.value ?? '';
            if (item.kind === 'integer') return String(item.value);
            return '';
          });
          if (argv.length > 0) commands.push(argv);
        }
      } else {
        // Inline command (e.g. "PING\r\n" or "SET a b\n")
        const lfIdx = this.buffer.indexOf(0x0a);
        if (lfIdx === -1) break;
        const line = this.buffer
          .subarray(0, lfIdx)
          .toString('latin1')
          .replace(/\r$/, '')
          .trim();
        this.buffer = this.buffer.subarray(lfIdx + 1);
        if (line.length > 0) {
          commands.push(parseCliCommand(line));
        }
      }
    }

    return commands;
  }

  private findCrlf(offset: number): number {
    for (let i = offset; i < this.buffer.length - 1; i++) {
      if (this.buffer[i] === 0x0d && this.buffer[i + 1] === 0x0a) return i;
    }
    return -1;
  }

  private tryParseValue(offset: number): { value: RespValue; nextOffset: number } | null {
    if (offset >= this.buffer.length) return null;
    const prefix = this.buffer[offset];
    if (prefix === 0x2a /* '*' */) return this.tryParseArray(offset);
    if (prefix === 0x24 /* '$' */) return this.tryParseBulk(offset);
    if (prefix === 0x2b /* '+' */ || prefix === 0x2d /* '-' */ || prefix === 0x3a /* ':' */) {
      const end = this.findCrlf(offset + 1);
      if (end === -1) return null;
      const text = this.buffer.subarray(offset + 1, end).toString('latin1');
      if (prefix === 0x2b) return { value: respSimple(text), nextOffset: end + 2 };
      if (prefix === 0x2d) return { value: respError(text), nextOffset: end + 2 };
      return { value: respInt(Number.parseInt(text, 10)), nextOffset: end + 2 };
    }
    throw new Error(`Protocol error: unexpected byte 0x${prefix.toString(16)}`);
  }

  private tryParseBulk(offset: number): { value: RespValue; nextOffset: number } | null {
    const lineEnd = this.findCrlf(offset + 1);
    if (lineEnd === -1) return null;
    const len = Number.parseInt(this.buffer.subarray(offset + 1, lineEnd).toString('latin1'), 10);
    if (Number.isNaN(len)) throw new Error('Protocol error: invalid bulk length');
    if (len === -1) return { value: RESP_NULL, nextOffset: lineEnd + 2 };
    const dataStart = lineEnd + 2;
    const dataEnd = dataStart + len;
    if (this.buffer.length < dataEnd + 2) return null;
    const str = this.buffer.subarray(dataStart, dataEnd).toString('latin1');
    return { value: respBulk(str), nextOffset: dataEnd + 2 };
  }

  private tryParseArray(offset: number): { value: RespValue; nextOffset: number } | null {
    const lineEnd = this.findCrlf(offset + 1);
    if (lineEnd === -1) return null;
    const count = Number.parseInt(this.buffer.subarray(offset + 1, lineEnd).toString('latin1'), 10);
    if (Number.isNaN(count)) throw new Error('Protocol error: invalid array length');
    if (count === -1) return { value: RESP_NULL_ARRAY, nextOffset: lineEnd + 2 };
    let cursor = lineEnd + 2;
    const items: RespValue[] = [];
    for (let i = 0; i < count; i++) {
      const parsed = this.tryParseValue(cursor);
      if (!parsed) return null;
      items.push(parsed.value);
      cursor = parsed.nextOffset;
    }
    return { value: respArray(items), nextOffset: cursor };
  }
}
