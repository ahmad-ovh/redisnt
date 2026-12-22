export type RespValue =
  | { kind: 'simple'; value: string }
  | { kind: 'error'; value: string }
  | { kind: 'integer'; value: number }
  | { kind: 'bulk'; value: string | null }
  | { kind: 'array'; value: RespValue[] | null };

export const RESP_OK: RespValue = { kind: 'simple', value: 'OK' };
export const RESP_PONG: RespValue = { kind: 'simple', value: 'PONG' };
export const RESP_QUEUED: RespValue = { kind: 'simple', value: 'QUEUED' };
export const RESP_NULL: RespValue = { kind: 'bulk', value: null };
export const RESP_NULL_ARRAY: RespValue = { kind: 'array', value: null };

export function respSimple(value: string): RespValue {
  return { kind: 'simple', value };
}

export function respError(value: string): RespValue {
  return { kind: 'error', value };
}

export function respInt(value: number): RespValue {
  return { kind: 'integer', value: Math.trunc(value) };
}

export function respBulk(value: string | null): RespValue {
  return { kind: 'bulk', value };
}

export function respArray(value: RespValue[] | null): RespValue {
  return { kind: 'array', value };
}

export function encodeResp(val: RespValue): string {
  switch (val.kind) {
    case 'simple':
      return `+${val.value}\r\n`;
    case 'error':
      return `-${val.value}\r\n`;
    case 'integer':
      return `:${val.value}\r\n`;
    case 'bulk': {
      if (val.value === null) return '$-1\r\n';
      const byteLen = Buffer.byteLength(val.value, 'utf8');
      return `$${byteLen}\r\n${val.value}\r\n`;
    }
    case 'array': {
      if (val.value === null) return '*-1\r\n';
      return `*${val.value.length}\r\n${val.value.map(encodeResp).join('')}`;
    }
  }
}

export function encodeRespCommand(args: string[]): string {
  return encodeResp(respArray(args.map((a) => respBulk(a))));
}

/**
 * Formats a RespValue cleanly for CLI / Web terminal display (like redis-cli).
 */
export function formatRespForHuman(val: RespValue, indent = ''): string {
  switch (val.kind) {
    case 'simple':
      return val.value;
    case 'error':
      return `(error) ${val.value}`;
    case 'integer':
      return `(integer) ${val.value}`;
    case 'bulk':
      return val.value === null ? '(nil)' : `"${val.value}"`;
    case 'array': {
      if (val.value === null) return '(nil)';
      if (val.value.length === 0) return '(empty array)';
      return val.value
        .map((item, idx) => `${indent}${idx + 1}) ${formatRespForHuman(item, indent + '   ')}`)
        .join('\n');
    }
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
      else current += ch;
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
    if (/\s/.test(ch)) {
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
 * Supports both RESP arrays (*N\r\n...) and inline commands (PING\r\n).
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
          .toString('utf8')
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
      const text = this.buffer.subarray(offset + 1, end).toString('utf8');
      if (prefix === 0x2b) return { value: respSimple(text), nextOffset: end + 2 };
      if (prefix === 0x2d) return { value: respError(text), nextOffset: end + 2 };
      return { value: respInt(Number.parseInt(text, 10)), nextOffset: end + 2 };
    }
    throw new Error(`Protocol error: unexpected byte 0x${prefix.toString(16)}`);
  }

  private tryParseBulk(offset: number): { value: RespValue; nextOffset: number } | null {
    const lineEnd = this.findCrlf(offset + 1);
    if (lineEnd === -1) return null;
    const len = Number.parseInt(this.buffer.subarray(offset + 1, lineEnd).toString('utf8'), 10);
    if (Number.isNaN(len)) throw new Error('Protocol error: invalid bulk length');
    if (len === -1) return { value: RESP_NULL, nextOffset: lineEnd + 2 };
    const dataStart = lineEnd + 2;
    const dataEnd = dataStart + len;
    if (this.buffer.length < dataEnd + 2) return null;
    const str = this.buffer.subarray(dataStart, dataEnd).toString('utf8');
    return { value: respBulk(str), nextOffset: dataEnd + 2 };
  }

  private tryParseArray(offset: number): { value: RespValue; nextOffset: number } | null {
    const lineEnd = this.findCrlf(offset + 1);
    if (lineEnd === -1) return null;
    const count = Number.parseInt(this.buffer.subarray(offset + 1, lineEnd).toString('utf8'), 10);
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
