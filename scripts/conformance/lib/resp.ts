/**
 * RESP2/RESP3 wire format.
 *
 * Replies keep every distinction visible on the wire (null bulk versus null array, the exact text
 * of a double) because a conformance check must not smooth those over. Strings are "binary"
 * strings, one character per byte, so arbitrary payloads compare and print safely.
 */
export type Reply =
  | { type: 'simple' | 'error' | 'bulk' | 'integer' | 'double' | 'bignumber' | 'verbatim' | 'boolean'; value: string }
  | { type: 'null-bulk' | 'null-array' | 'null' }
  /** `map` holds its keys and values alternating, exactly as they are sent. */
  | { type: 'array' | 'set' | 'push' | 'map'; items: Reply[] }
  /** Not wire types: what the client observed instead of a reply. */
  | { type: 'no-reply' | 'closed' };

export type ScalarReply = Extract<Reply, { value: string }>;
export type AggregateReply = Extract<Reply, { items: Reply[] }>;

export const isAggregate = (reply: Reply): reply is AggregateReply => 'items' in reply;
export const isScalar = (reply: Reply): reply is ScalarReply => 'value' in reply;

const SCALAR_TYPES: Record<string, ScalarReply['type']> = {
  '+': 'simple',
  '-': 'error',
  ':': 'integer',
  ',': 'double',
  '(': 'bignumber',
  '#': 'boolean'
};
const BLOB_TYPES: Record<string, ScalarReply['type']> = { $: 'bulk', '=': 'verbatim', '!': 'error' };
const AGGREGATE_TYPES: Record<string, AggregateReply['type']> = { '*': 'array', '~': 'set', '>': 'push', '%': 'map' };

const CRLF = Buffer.from('\r\n');

export function encodeCommand(argv: readonly string[]): Buffer {
  const parts = argv.map((arg) => `$${arg.length}\r\n${arg}\r\n`);
  return Buffer.from(`*${argv.length}\r\n${parts.join('')}`, 'latin1');
}

/** Incremental parser: feed it chunks, take complete replies out. */
export class ReplyParser {
  private buffer: Buffer = Buffer.alloc(0);
  private offset = 0;

  push(chunk: Buffer): Reply[] {
    this.buffer = Buffer.concat([this.buffer.subarray(this.offset), chunk]);
    this.offset = 0;

    const replies: Reply[] = [];
    for (;;) {
      const start = this.offset;
      const reply = this.read();
      if (!reply) {
        this.offset = start;
        return replies;
      }
      replies.push(reply);
    }
  }

  /** Reads one reply, or returns undefined when the buffer ends in the middle of it. */
  private read(): Reply | undefined {
    const line = this.readLine();
    if (line === undefined) return undefined;
    const marker = line.charAt(0);
    const rest = line.slice(1);

    if (marker === '_') return { type: 'null' };
    const scalar = SCALAR_TYPES[marker];
    if (scalar) return { type: scalar, value: rest };

    const length = Number(rest);
    const blob = BLOB_TYPES[marker];
    if (blob) {
      if (length === -1) return { type: 'null-bulk' };
      const value = this.readBlob(length);
      return value === undefined ? undefined : { type: blob, value };
    }

    const aggregate = AGGREGATE_TYPES[marker];
    if (aggregate) {
      if (length === -1) return { type: 'null-array' };
      const items = this.readItems(aggregate === 'map' ? length * 2 : length);
      return items && { type: aggregate, items };
    }
    throw new Error(`Unexpected RESP line ${JSON.stringify(line)}`);
  }

  private readLine(): string | undefined {
    const end = this.buffer.indexOf(CRLF, this.offset);
    if (end === -1) return undefined;
    const line = this.buffer.toString('latin1', this.offset, end);
    this.offset = end + CRLF.length;
    return line;
  }

  private readBlob(length: number): string | undefined {
    const end = this.offset + length;
    if (this.buffer.length < end + CRLF.length) return undefined;
    const value = this.buffer.toString('latin1', this.offset, end);
    this.offset = end + CRLF.length;
    return value;
  }

  private readItems(count: number): Reply[] | undefined {
    const items: Reply[] = [];
    while (items.length < count) {
      const item = this.read();
      if (!item) return undefined;
      items.push(item);
    }
    return items;
  }
}

const quote = (text: string): string =>
  `"${text.replace(/[\\"]/g, '\\$&').replace(/[^\x20-\x7e]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)}"`;

/** One-line rendering that keeps the wire type visible. */
export function formatReply(reply: Reply): string {
  if (isAggregate(reply)) return `${reply.type}[${reply.items.map(formatReply).join(', ')}]`;
  if (!isScalar(reply)) return `(${reply.type})`;
  if (reply.type === 'bulk') return quote(reply.value);
  return `${reply.type}(${reply.type === 'integer' ? reply.value : quote(reply.value)})`;
}

/** Renders a command so that it can be pasted into redis-cli. */
export const formatCommand = (argv: readonly string[]): string =>
  argv.map((arg) => (/^[\w.,:*+()[\]{}@=<>~!%^/|-]+$/.test(arg) ? arg : quote(arg))).join(' ');
