import { RESP_NULL_ARRAY, respArray, respBulk, respBulks, respSimple, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import {
  formatStreamId,
  MAX_STREAM_ID,
  MIN_STREAM_ID,
  nextStreamId,
  previousStreamId,
  type StreamEntry,
  type StreamId
} from '../stream.js';
import type { CommandContext } from './spec.js';

const MAX_UINT64 = MAX_STREAM_ID.seq;

const invalidId = () => new RedisError('ERR Invalid stream ID specified as stream command argument');

function uint64(raw: string): bigint | null {
  if (!/^(0|[1-9]\d{0,19})$/.test(raw)) return null;
  const n = BigInt(raw);
  return n <= MAX_UINT64 ? n : null;
}

/** `ms` or `ms-seq`, or null. */
export function parseId(raw: string, missingSeq = 0n): StreamId | null {
  const dash = raw.indexOf('-');
  const ms = uint64(dash === -1 ? raw : raw.slice(0, dash));
  const seq = dash === -1 ? missingSeq : uint64(raw.slice(dash + 1));
  return ms === null || seq === null ? null : { ms, seq };
}

export function idArg(raw: string, missingSeq = 0n): StreamId {
  const id = parseId(raw, missingSeq);
  if (!id) throw invalidId();
  return id;
}

/** Like `idArg`, and `-` and `+` stand for the smallest and the greatest ID. */
export function edgeIdArg(raw: string, missingSeq = 0n): StreamId {
  if (raw === '-') return MIN_STREAM_ID;
  return raw === '+' ? MAX_STREAM_ID : idArg(raw, missingSeq);
}

const isExclusive = (raw: string): boolean => raw.length > 1 && raw.startsWith('(');

export function rangeStartArg(raw: string): StreamId {
  if (!isExclusive(raw)) return edgeIdArg(raw);
  const id = nextStreamId(idArg(raw.slice(1)));
  if (!id) throw new RedisError('ERR invalid start ID for the interval');
  return id;
}

export function rangeEndArg(raw: string): StreamId {
  if (!isExclusive(raw)) return edgeIdArg(raw, MAX_UINT64);
  const id = previousStreamId(idArg(raw.slice(1), MAX_UINT64));
  if (!id) throw new RedisError('ERR invalid end ID for the interval');
  return id;
}

export const respId = (id: StreamId): RespValue => respBulk(formatStreamId(id));

export const respEntry = ({ id, fields }: StreamEntry): RespValue => respArray([respId(id), respBulks(fields)]);

export const respDeletedEntry = (id: StreamId): RespValue => respArray([respId(id), RESP_NULL_ARRAY]);

export const noGroup = (key: string, group: string, where = '') =>
  new RedisError(`NOGROUP No such key '${key}' or consumer group '${group}'${where}`);

export const noGroupInKey = (key: string, group: string) =>
  new RedisError(`NOGROUP No such consumer group '${group}' for key name '${key}'`);

export const badSubcommand = (command: string, sub: string) =>
  new RedisError(
    `ERR unknown subcommand or wrong number of arguments for '${sub.slice(0, 128)}'. Try ${command} HELP.`
  );

export interface Subcommand {
  /** Counts the command and the subcommand, as in Redis' command table. */
  arity: number;
  run: (ctx: CommandContext) => RespValue;
}

export function runSubcommand(command: string, table: Record<string, Subcommand>, ctx: CommandContext): RespValue {
  const [raw] = ctx.args;
  const sub = Object.hasOwn(table, raw.toUpperCase()) ? table[raw.toUpperCase()] : undefined;
  if (!sub) throw new RedisError(`ERR unknown subcommand '${raw.slice(0, 128)}'. Try ${command} HELP.`);
  const argc = ctx.argv.length;
  if (sub.arity >= 0 ? argc !== sub.arity : argc < -sub.arity) {
    throw new RedisError(`ERR wrong number of arguments for '${command.toLowerCase()}|${raw.toLowerCase()}' command`);
  }
  return sub.run(ctx);
}

export const helpReply = (command: string, lines: string[]): RespValue =>
  respArray(
    [
      `${command} <subcommand> [<arg> [value] [opt] ...]. Subcommands are:`,
      ...lines,
      'HELP',
      '    Prints this help.'
    ].map(respSimple)
  );

/** Reads options one by one. `handle` gets the upper-case name and a way to take its value. */
export function readOptions(
  options: string[],
  handle: (name: string, value: () => string) => boolean | void,
  unknown: (raw: string) => RedisError = syntaxError
): void {
  for (let i = 0; i < options.length; i++) {
    const raw = options[i];
    const value = () => {
      if (i + 1 >= options.length) throw unknown(raw);
      return options[++i];
    };
    if (handle(raw.toUpperCase(), value) === false) throw unknown(raw);
  }
}
