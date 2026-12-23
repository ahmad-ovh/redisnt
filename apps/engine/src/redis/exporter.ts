import { encodeRespCommand, type RespValue } from '../resp/codec.js';
import { toText } from './bytes.js';

type Run = (...argv: string[]) => Promise<RespValue>;

const texts = (reply: RespValue): string[] => {
  switch (reply.kind) {
    case 'bulk':
    case 'simple':
      return [reply.value ?? ''];
    case 'double':
    case 'integer':
      return [String(reply.value)];
    case 'array':
    case 'set':
      return (reply.value ?? []).flatMap(texts);
    case 'map':
      return reply.value.flat().flatMap(texts);
    default:
      return [];
  }
};

/** Pairs up a flat `field, value, field, value` list. */
const pairs = (flat: string[]): Array<[string, string]> =>
  Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);

/**
 * Writes the database as JSON, or as RESP commands that `redis-cli --pipe` can load into real Redis.
 * Consumer groups are state of the readers, not data, and are left out.
 */
export async function exportDatabase(
  db: { dbId: string; regionIndex: number; expiresAt: number },
  keys: string[],
  run: Run,
  format: 'json' | 'resp'
): Promise<string> {
  const records: Record<string, { type: string; value: unknown; expiresAt: number | null }> = {};
  const commands: string[][] = [];
  for (const key of keys) {
    const [type] = texts(await run('TYPE', key));
    const [ttl] = texts(await run('PTTL', key));
    let value: unknown;
    switch (type) {
      case 'string': {
        const [text] = texts(await run('GET', key));
        value = toText(text);
        commands.push(['SET', key, text]);
        break;
      }
      case 'list': {
        const items = texts(await run('LRANGE', key, '0', '-1'));
        value = items.map(toText);
        commands.push(['RPUSH', key, ...items]);
        break;
      }
      case 'hash': {
        const flat = texts(await run('HGETALL', key));
        value = Object.fromEntries(pairs(flat).map(([f, v]) => [toText(f), toText(v)]));
        commands.push(['HSET', key, ...flat]);
        break;
      }
      case 'set': {
        const members = texts(await run('SMEMBERS', key));
        value = members.map(toText);
        commands.push(['SADD', key, ...members]);
        break;
      }
      case 'zset': {
        const flat = pairs(texts(await run('ZRANGE', key, '0', '-1', 'WITHSCORES')));
        value = Object.fromEntries(flat.map(([member, score]) => [toText(member), Number(score)]));
        commands.push(['ZADD', key, ...flat.flatMap(([member, score]) => [score, member])]);
        break;
      }
      case 'stream': {
        const reply = await run('XRANGE', key, '-', '+');
        const entries = (reply.kind === 'array' ? reply.value ?? [] : []).map(texts);
        value = entries.map(([id, ...fields]) => ({ id, fields: fields.map(toText) }));
        for (const [id, ...fields] of entries) commands.push(['XADD', key, id, ...fields]);
        break;
      }
      default:
        continue; // Expired while exporting.
    }
    const expiresAt = Number(ttl) >= 0 ? Date.now() + Number(ttl) : null;
    if (expiresAt !== null) commands.push(['PEXPIREAT', key, String(expiresAt)]);
    records[toText(key)] = { type, value, expiresAt };
  }
  if (format === 'resp') return commands.map(encodeRespCommand).join('');
  return JSON.stringify(
    {
      dbId: db.dbId,
      regionIndex: db.regionIndex,
      exportedAt: new Date().toISOString(),
      expiresAt: new Date(db.expiresAt).toISOString(),
      records
    },
    null,
    2
  );
}
