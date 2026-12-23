/**
 * Random command generators, grouped by family.
 *
 * All families draw keys from one small pool, so commands regularly meet keys of the wrong type.
 * Some things are deliberately never generated, because they would make two correct servers
 * diverge: random or clock-derived state (`SPOP` of part of a set, `XADD *`), expiries short
 * enough to fire during a run, and lexicographic ranges over members with different scores.
 */
import type { Random } from './random.js';

type Generate = (r: Random) => string[];

export interface Grammar {
  /** Commands that create data. They are drawn more often, or most reads would hit missing keys. */
  fill: string[];
  /** Argument generators by command name. */
  commands: Record<string, Generate>;
}

export const KEYS = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5'];
const FAR_FUTURE_S = 4_102_444_800; // 2100-01-01

const VALUES = ['a', 'b', 'c', 'hello', '', '0', '1', '-5', '10', '3.5', '007', ' 1', '1e3', '\xff\x00\r\n', 'x'.repeat(70)];
const INTEGERS = ['0', '1', '-1', '2', '7', '-20', '100', '9223372036854775807', '-9223372036854775808'];
const FLOATS = ['0', '1', '-1', '0.1', '1.5', '-2.25', '3e2', '1e17', '0.0001', '5.0e-3', '100'];
const SCORES = [...FLOATS, 'inf', '-inf', '+inf'];
const BAD_ARGUMENTS = ['', 'abc', '-1', '0', '1.5', 'nan', 'inf', '9223372036854775807', '9223372036854775808', 'NX', 'LIMIT', 'COUNT'];
const PATTERNS = ['*', 'k*', '?', 'k[0-2]', '[^a]*', 'h?llo', '\\*', '*a*', ''];
const STREAM_IDS = ['0', '1', '1-1', '2-5', '3-*', '5', '7-2', '9', '12-0', '20-1', '50', '18446744073709551615-18446744073709551615'];

const key: (r: Random) => string = (r) => r.pick(KEYS);
const value = (r: Random): string => r.pick(VALUES);
const integer = (r: Random): string => (r.chance(0.8) ? String(r.int(-20, 20)) : r.pick(INTEGERS));
const float = (r: Random): string => r.pick(FLOATS);
const member = (r: Random): string => (r.chance(0.8) ? `m${r.int(0, 11)}` : value(r));
const field = (r: Random): string => (r.chance(0.8) ? `f${r.int(0, 7)}` : value(r));
const index = (r: Random): string => String(r.int(-8, 8));
const count = (r: Random): string => String(r.int(0, 6));
const keys = (r: Random, min = 1, max = 3): string[] => r.many(min, max, () => key(r));
const numKeys = (r: Random): string[] => {
  const chosen = keys(r);
  const claimed = r.chance(0.05) ? r.int(-1, 5) : chosen.length;
  return [String(claimed), ...chosen];
};
const limit = (r: Random): string[] => ['LIMIT', String(r.int(-1, 4)), String(r.int(-1, 5))];
const ttlSeconds = (r: Random): string => r.pick(['1000', '5000', '100000', '0', '-1']);
const expiryCondition = (r: Random): string[] => r.maybe(0.4, () => r.many(1, 2, () => r.pick(['NX', 'XX', 'GT', 'LT'])));

const strings: Grammar = {
  fill: ['SET', 'MSET', 'APPEND'],
  commands: {
    SET: (r) => [
      key(r),
      value(r),
      ...r.maybe(0.2, () => [r.pick(['NX', 'XX', 'nx'])]),
      ...r.maybe(0.2, () => ['GET']),
      ...r.maybe(0.2, () => r.pick([['EX', '1000'], ['PX', '1000000'], ['EXAT', String(FAR_FUTURE_S)], ['KEEPTTL'], ['EX', '0'], ['PX', '-1']]))
    ],
    GET: (r) => [key(r)],
    GETSET: (r) => [key(r), value(r)],
    GETDEL: (r) => [key(r)],
    GETEX: (r) => [key(r), ...r.pick([[], ['PERSIST'], ['EX', '1000'], ['PX', '900000'], ['EXAT', '1'], ['EX', '0'], ['PERSIST', 'EX', '5']])],
    SETNX: (r) => [key(r), value(r)],
    SETEX: (r) => [key(r), ttlSeconds(r), value(r)],
    PSETEX: (r) => [key(r), r.pick(['1000000', '0', '-5']), value(r)],
    MSET: (r) => r.many(1, 3, () => [key(r), value(r)]).flat(),
    MSETNX: (r) => r.many(1, 2, () => [key(r), value(r)]).flat(),
    MGET: (r) => keys(r, 1, 4),
    APPEND: (r) => [key(r), value(r)],
    STRLEN: (r) => [key(r)],
    GETRANGE: (r) => [key(r), index(r), index(r)],
    SUBSTR: (r) => [key(r), index(r), index(r)],
    SETRANGE: (r) => [key(r), String(r.int(-1, 20)), value(r)],
    INCR: (r) => [key(r)],
    DECR: (r) => [key(r)],
    INCRBY: (r) => [key(r), integer(r)],
    DECRBY: (r) => [key(r), integer(r)],
    INCRBYFLOAT: (r) => [key(r), float(r)],
    LCS: (r) => [key(r), key(r), ...r.pick([[], ['LEN'], ['IDX'], ['IDX', 'MINMATCHLEN', '2'], ['IDX', 'WITHMATCHLEN'], ['LEN', 'IDX']])]
  }
};

const keyspace: Grammar = {
  fill: ['SET', 'RPUSH', 'HSET', 'SADD', 'ZADD'],
  commands: {
    SET: (r) => [key(r), value(r)],
    RPUSH: (r) => [key(r), ...r.many(1, 3, () => value(r))],
    HSET: (r) => [key(r), field(r), value(r)],
    SADD: (r) => [key(r), ...r.many(1, 3, () => r.pick(['1', '2', '3', 'x']))],
    ZADD: (r) => [key(r), float(r), member(r)],
    DEL: (r) => keys(r),
    UNLINK: (r) => keys(r),
    EXISTS: (r) => keys(r),
    TOUCH: (r) => keys(r),
    TYPE: (r) => [key(r)],
    RENAME: (r) => [key(r), key(r)],
    RENAMENX: (r) => [key(r), key(r)],
    COPY: (r) => [key(r), key(r), ...r.maybe(0.5, () => ['REPLACE'])],
    KEYS: (r) => [r.pick(PATTERNS)],
    DBSIZE: () => [],
    EXPIRE: (r) => [key(r), ttlSeconds(r), ...expiryCondition(r)],
    PEXPIRE: (r) => [key(r), r.pick(['1000000', '9000000', '-1']), ...expiryCondition(r)],
    EXPIREAT: (r) => [key(r), r.pick([String(FAR_FUTURE_S), String(FAR_FUTURE_S + 500), '1']), ...expiryCondition(r)],
    PEXPIREAT: (r) => [key(r), r.pick([`${FAR_FUTURE_S}000`, '1']), ...expiryCondition(r)],
    TTL: (r) => [key(r)],
    PTTL: (r) => [key(r)],
    EXPIRETIME: (r) => [key(r)],
    PEXPIRETIME: (r) => [key(r)],
    PERSIST: (r) => [key(r)],
    OBJECT: (r) => [r.pick(['ENCODING', 'REFCOUNT', 'FREQ']), key(r)],
    SCAN: (r) => ['0', 'COUNT', '1000', ...r.maybe(0.4, () => ['MATCH', r.pick(PATTERNS)]), ...r.maybe(0.4, () => ['TYPE', r.pick(['string', 'list', 'zset', 'nope'])])]
  }
};

const bitType = (r: Random): string => `${r.pick(['u', 'i'])}${r.pick([1, 4, 5, 8, 16, 33, 63, 64])}`;
const bitOffset = (r: Random): string => (r.chance(0.3) ? `#${r.int(0, 5)}` : String(r.int(0, 60)));

const bitmaps: Grammar = {
  fill: ['SETBIT', 'SET'],
  commands: {
    SET: (r) => [key(r), r.pick(['foobar', '\xff\xf0\x00', '\x00\x00', '', '\x01', 'abc'])],
    SETBIT: (r) => [key(r), String(r.int(0, 60)), r.pick(['0', '1', '1', '2'])],
    GETBIT: (r) => [key(r), String(r.int(-1, 80))],
    BITCOUNT: (r) => [key(r), ...r.pick([[], [index(r), index(r)], [index(r), index(r), 'BIT'], [index(r), index(r), 'BYTE'], [index(r)]])],
    BITPOS: (r) => [key(r), r.pick(['0', '1']), ...r.pick([[], [index(r)], [index(r), index(r)], [index(r), index(r), 'BIT']])],
    BITOP: (r) => [r.pick(['AND', 'OR', 'XOR', 'NOT', 'not']), key(r), ...keys(r)],
    BITFIELD: (r) => [
      key(r),
      ...r
        .many(1, 4, () =>
          r.pick([
            ['GET', bitType(r), bitOffset(r)],
            ['SET', bitType(r), bitOffset(r), integer(r)],
            ['INCRBY', bitType(r), bitOffset(r), integer(r)],
            ['OVERFLOW', r.pick(['WRAP', 'SAT', 'FAIL'])]
          ])
        )
        .flat()
    ],
    BITFIELD_RO: (r) => [key(r), 'GET', bitType(r), bitOffset(r)]
  }
};

const hyperloglog: Grammar = {
  fill: ['PFADD'],
  commands: {
    PFADD: (r) => [key(r), ...r.many(0, 20, () => `e${r.int(0, 5_000)}`)],
    PFCOUNT: (r) => keys(r),
    PFMERGE: (r) => [key(r), ...keys(r, 0, 3)],
    STRLEN: (r) => [key(r)]
  }
};

const side = (r: Random): string => r.pick(['LEFT', 'RIGHT', 'left']);

const lists: Grammar = {
  fill: ['RPUSH', 'LPUSH'],
  commands: {
    LPUSH: (r) => [key(r), ...r.many(1, 4, () => value(r))],
    RPUSH: (r) => [key(r), ...r.many(1, 4, () => value(r))],
    LPUSHX: (r) => [key(r), value(r)],
    RPUSHX: (r) => [key(r), value(r)],
    LPOP: (r) => [key(r), ...r.maybe(0.4, () => [count(r)])],
    RPOP: (r) => [key(r), ...r.maybe(0.4, () => [count(r)])],
    LLEN: (r) => [key(r)],
    LRANGE: (r) => [key(r), index(r), index(r)],
    LINDEX: (r) => [key(r), index(r)],
    LSET: (r) => [key(r), index(r), value(r)],
    LINSERT: (r) => [key(r), r.pick(['BEFORE', 'AFTER', 'after']), value(r), value(r)],
    LREM: (r) => [key(r), String(r.int(-2, 2)), value(r)],
    LTRIM: (r) => [key(r), index(r), index(r)],
    LPOS: (r) => [
      key(r),
      value(r),
      ...r.maybe(0.4, () => ['RANK', String(r.int(-3, 3))]),
      ...r.maybe(0.4, () => ['COUNT', count(r)]),
      ...r.maybe(0.3, () => ['MAXLEN', count(r)])
    ],
    RPOPLPUSH: (r) => [key(r), key(r)],
    LMOVE: (r) => [key(r), key(r), side(r), side(r)],
    LMPOP: (r) => [...numKeys(r), side(r), ...r.maybe(0.5, () => ['COUNT', count(r)])],
    SORT: (r) => [key(r), ...r.maybe(0.3, () => limit(r)), ...r.maybe(0.3, () => ['DESC']), ...r.maybe(0.5, () => ['ALPHA'])]
  }
};

const hashes: Grammar = {
  fill: ['HSET', 'HMSET'],
  commands: {
    HSET: (r) => [key(r), ...r.many(1, 3, () => [field(r), value(r)]).flat()],
    HMSET: (r) => [key(r), ...r.many(1, 3, () => [field(r), value(r)]).flat()],
    HSETNX: (r) => [key(r), field(r), value(r)],
    HGET: (r) => [key(r), field(r)],
    HMGET: (r) => [key(r), ...r.many(1, 4, () => field(r))],
    HGETALL: (r) => [key(r)],
    HKEYS: (r) => [key(r)],
    HVALS: (r) => [key(r)],
    HLEN: (r) => [key(r)],
    HSTRLEN: (r) => [key(r), field(r)],
    HEXISTS: (r) => [key(r), field(r)],
    HDEL: (r) => [key(r), ...r.many(1, 3, () => field(r))],
    HINCRBY: (r) => [key(r), field(r), integer(r)],
    HINCRBYFLOAT: (r) => [key(r), field(r), float(r)],
    HSCAN: (r) => [key(r), '0', 'COUNT', '1000', ...r.maybe(0.4, () => ['MATCH', r.pick(PATTERNS)])]
  }
};

const sets: Grammar = {
  fill: ['SADD'],
  commands: {
    SADD: (r) => [key(r), ...r.many(1, 5, () => (r.chance(0.5) ? String(r.int(0, 9)) : member(r)))],
    SREM: (r) => [key(r), ...r.many(1, 3, () => member(r))],
    SCARD: (r) => [key(r)],
    SISMEMBER: (r) => [key(r), member(r)],
    SMISMEMBER: (r) => [key(r), ...r.many(1, 4, () => member(r))],
    SMEMBERS: (r) => [key(r)],
    SMOVE: (r) => [key(r), key(r), member(r)],
    SPOP: (r) => [key(r), r.pick(['0', '1000'])],
    SRANDMEMBER: (r) => [key(r), String(r.int(-5, 5))],
    SINTER: (r) => keys(r),
    SUNION: (r) => keys(r),
    SDIFF: (r) => keys(r),
    SINTERSTORE: (r) => [key(r), ...keys(r)],
    SUNIONSTORE: (r) => [key(r), ...keys(r)],
    SDIFFSTORE: (r) => [key(r), ...keys(r)],
    SINTERCARD: (r) => [...numKeys(r), ...r.maybe(0.5, () => ['LIMIT', count(r)])],
    SSCAN: (r) => [key(r), '0', 'COUNT', '1000', ...r.maybe(0.4, () => ['MATCH', r.pick(PATTERNS)])]
  }
};

const scoreBound = (r: Random): string => `${r.chance(0.3) ? '(' : ''}${r.pick(SCORES)}`;
const lexBound = (r: Random): string => r.pick(['-', '+', '[m1', '(m1', '[m5', '(m9', '[', 'm3']);
/** Every member of these keys has score 0, without which BYLEX results are unspecified. */
const LEX_KEYS = ['lex0', 'lex1'];
const lexRange: Generate = (r) => [r.pick(LEX_KEYS), lexBound(r), lexBound(r)];
const withScores = (r: Random): string[] => r.maybe(0.4, () => ['WITHSCORES']);
const aggregate = (r: Random, sources: number): string[] => [
  ...r.maybe(0.3, () => ['WEIGHTS', ...Array.from({ length: sources }, () => r.pick(['1', '2', '-1', '0.5', 'inf']))]),
  ...r.maybe(0.3, () => ['AGGREGATE', r.pick(['SUM', 'MIN', 'max'])])
];
const combine =
  (prefix: (r: Random) => string[], suffix: (r: Random) => string[]): Generate =>
  (r) => {
    const sources = numKeys(r);
    return [...prefix(r), ...sources, ...aggregate(r, sources.length - 1), ...suffix(r)];
  };

const zrange: Generate = (r) => {
  const range = r.pick([
    [key(r), index(r), index(r)],
    [key(r), scoreBound(r), scoreBound(r), 'BYSCORE'],
    [...lexRange(r), 'BYLEX']
  ]);
  return [...range, ...r.maybe(0.3, () => ['REV']), ...r.maybe(0.3, () => limit(r))];
};

const sortedSets: Grammar = {
  fill: ['ZADD'],
  commands: {
    ZADD: (r) =>
      r.chance(0.2)
        ? [r.pick(LEX_KEYS), ...r.many(1, 4, () => ['0', member(r)]).flat()]
        : [
            key(r),
            ...r.maybe(0.3, () => r.many(1, 2, () => r.pick(['NX', 'XX', 'GT', 'LT', 'CH']))),
            ...(r.chance(0.1) ? ['INCR', r.pick(SCORES), member(r)] : r.many(1, 4, () => [r.pick(SCORES), member(r)]).flat())
          ],
    ZREM: (r) => [key(r), ...r.many(1, 3, () => member(r))],
    ZCARD: (r) => [key(r)],
    ZSCORE: (r) => [key(r), member(r)],
    ZMSCORE: (r) => [key(r), ...r.many(1, 3, () => member(r))],
    ZINCRBY: (r) => [key(r), r.pick(SCORES), member(r)],
    ZRANK: (r) => [key(r), member(r)],
    ZREVRANK: (r) => [key(r), member(r)],
    ZCOUNT: (r) => [key(r), scoreBound(r), scoreBound(r)],
    ZLEXCOUNT: lexRange,
    ZRANGE: (r) => [...zrange(r), ...withScores(r)],
    ZRANGESTORE: (r) => [key(r), ...zrange(r)],
    ZREVRANGE: (r) => [key(r), index(r), index(r), ...withScores(r)],
    ZRANGEBYSCORE: (r) => [key(r), scoreBound(r), scoreBound(r), ...withScores(r), ...r.maybe(0.3, () => limit(r))],
    ZREVRANGEBYSCORE: (r) => [key(r), scoreBound(r), scoreBound(r), ...withScores(r), ...r.maybe(0.3, () => limit(r))],
    ZRANGEBYLEX: (r) => [...lexRange(r), ...r.maybe(0.3, () => limit(r))],
    ZREVRANGEBYLEX: (r) => [...lexRange(r), ...r.maybe(0.3, () => limit(r))],
    ZREMRANGEBYRANK: (r) => [key(r), index(r), index(r)],
    ZREMRANGEBYSCORE: (r) => [key(r), scoreBound(r), scoreBound(r)],
    ZREMRANGEBYLEX: lexRange,
    ZPOPMIN: (r) => [key(r), ...r.maybe(0.5, () => [count(r)])],
    ZPOPMAX: (r) => [key(r), ...r.maybe(0.5, () => [count(r)])],
    ZMPOP: (r) => [...numKeys(r), r.pick(['MIN', 'MAX']), ...r.maybe(0.5, () => ['COUNT', count(r)])],
    ZUNION: combine(() => [], withScores),
    ZINTER: combine(() => [], withScores),
    ZUNIONSTORE: combine((r) => [key(r)], () => []),
    ZINTERSTORE: combine((r) => [key(r)], () => []),
    ZDIFF: (r) => [...numKeys(r), ...withScores(r)],
    ZDIFFSTORE: (r) => [key(r), ...numKeys(r)],
    ZINTERCARD: (r) => [...numKeys(r), ...r.maybe(0.5, () => ['LIMIT', count(r)])],
    ZRANDMEMBER: (r) => [key(r), String(r.int(-5, 5)), ...withScores(r)],
    ZSCAN: (r) => [key(r), '0', 'COUNT', '1000']
  }
};

const PLACES: ReadonlyArray<readonly [lon: string, lat: string, name: string]> = [
  ['13.361389', '38.115556', 'Palermo'],
  ['15.087269', '37.502669', 'Catania'],
  ['2.349014', '48.864716', 'Paris'],
  ['-0.127758', '51.507351', 'London'],
  ['-122.419416', '37.774929', 'SanFrancisco'],
  ['179.99', '-16.5', 'Taveuni'],
  ['0', '0', 'NullIsland']
];
const place = (r: Random): string => r.pick(PLACES)[2];
const unit = (r: Random): string => r.pick(['m', 'km', 'mi', 'ft', 'KM']);
const radius = (r: Random): string => r.pick(['100', '200', '1500', '20000', '0.5']);
/** COUNT without a direction implies ASC; COUNT ... ANY is left out because its choice is arbitrary. */
const geoOrder = (r: Random): string[] => [...r.maybe(0.5, () => [r.pick(['ASC', 'DESC'])]), ...r.maybe(0.3, () => ['COUNT', String(r.int(0, 4))])];
const geoDetails = (r: Random): string[] => ['WITHCOORD', 'WITHDIST', 'WITHHASH'].filter(() => r.chance(0.3));
const geoArea = (r: Random): string[] => [
  ...(r.chance(0.5) ? ['FROMMEMBER', place(r)] : ['FROMLONLAT', ...r.pick(PLACES).slice(0, 2)]),
  ...(r.chance(0.5) ? ['BYRADIUS', radius(r), unit(r)] : ['BYBOX', radius(r), radius(r), unit(r)])
];

const geo: Grammar = {
  fill: ['GEOADD'],
  commands: {
    GEOADD: (r) => [key(r), ...r.maybe(0.2, () => [r.pick(['NX', 'XX', 'CH'])]), ...r.many(1, 3, () => [...(r.chance(0.95) ? r.pick(PLACES) : ['200', '95', 'nowhere'])]).flat()],
    GEOPOS: (r) => [key(r), ...r.many(1, 3, () => place(r))],
    GEOHASH: (r) => [key(r), ...r.many(1, 3, () => place(r))],
    GEODIST: (r) => [key(r), place(r), place(r), ...r.maybe(0.6, () => [unit(r)])],
    GEOSEARCH: (r) => [key(r), ...geoArea(r), ...geoOrder(r), ...geoDetails(r)],
    GEOSEARCHSTORE: (r) => [key(r), key(r), ...geoArea(r), ...geoOrder(r), ...r.maybe(0.3, () => ['STOREDIST'])],
    GEORADIUS: (r) => [key(r), ...r.pick(PLACES).slice(0, 2), radius(r), unit(r), ...geoDetails(r), ...geoOrder(r)],
    GEORADIUSBYMEMBER: (r) => [key(r), place(r), radius(r), unit(r), ...geoDetails(r), ...geoOrder(r)],
    ZRANGE: (r) => [key(r), '0', '-1', 'WITHSCORES']
  }
};

const streamId = (r: Random): string => (r.chance(0.7) ? `${r.int(1, 60)}-${r.int(0, 3)}` : r.pick(STREAM_IDS));
const rangeId = (r: Random): string => r.pick(['-', '+', '0', '5', '(3-1', '(10', `${r.int(1, 60)}`, '20-1']);
const group = (r: Random): string => r.pick(['g1', 'g2']);
const consumer = (r: Random): string => r.pick(['alice', 'bob']);
const trim = (r: Random): string[] => r.pick([['MAXLEN', count(r)], ['MAXLEN', '=', count(r)], ['MINID', String(r.int(0, 60))], ['MAXLEN', '~', '2'], ['MAXLEN', '2', 'LIMIT', '5']]);

const streams: Grammar = {
  fill: ['XADD', 'XADD', 'XGROUP'],
  commands: {
    XADD: (r) => [key(r), ...r.maybe(0.1, () => ['NOMKSTREAM']), ...r.maybe(0.15, () => trim(r)), streamId(r), ...r.many(1, 2, () => [field(r), value(r)]).flat()],
    XLEN: (r) => [key(r)],
    XRANGE: (r) => [key(r), rangeId(r), rangeId(r), ...r.maybe(0.3, () => ['COUNT', count(r)])],
    XREVRANGE: (r) => [key(r), rangeId(r), rangeId(r), ...r.maybe(0.3, () => ['COUNT', count(r)])],
    XDEL: (r) => [key(r), ...r.many(1, 2, () => streamId(r))],
    XTRIM: (r) => [key(r), ...trim(r)],
    XREAD: (r) => [...r.maybe(0.4, () => ['COUNT', count(r)]), 'STREAMS', key(r), key(r), r.pick(['0', '5-1', '$']), r.pick(['0', '10'])],
    XSETID: (r) => [key(r), streamId(r)],
    XGROUP: (r) =>
      r.pick([
        ['CREATE', key(r), group(r), r.pick(['0', '$', '5']), ...r.maybe(0.7, () => ['MKSTREAM'])],
        ['CREATE', key(r), group(r), '0', 'MKSTREAM'],
        ['CREATECONSUMER', key(r), group(r), consumer(r)],
        ['DELCONSUMER', key(r), group(r), consumer(r)],
        ['SETID', key(r), group(r), r.pick(['0', '$', '7'])],
        ['DESTROY', key(r), group(r)]
      ]),
    XREADGROUP: (r) => ['GROUP', group(r), consumer(r), ...r.maybe(0.5, () => ['COUNT', count(r)]), ...r.maybe(0.2, () => ['NOACK']), 'STREAMS', key(r), r.pick(['>', '>', '0', '5'])],
    XACK: (r) => [key(r), group(r), ...r.many(1, 3, () => streamId(r))],
    XPENDING: (r) => [key(r), group(r), ...r.maybe(0.6, () => ['-', '+', '10', ...r.maybe(0.4, () => [consumer(r)])])],
    XCLAIM: (r) => [key(r), group(r), consumer(r), r.pick(['0', '99999999']), streamId(r), ...r.maybe(0.2, () => ['JUSTID']), ...r.maybe(0.2, () => ['FORCE'])],
    XAUTOCLAIM: (r) => [key(r), group(r), consumer(r), '0', r.pick(['0', '-', '5']), ...r.maybe(0.4, () => ['COUNT', count(r)]), ...r.maybe(0.3, () => ['JUSTID'])],
    XINFO: (r) => r.pick([['STREAM', key(r)], ['GROUPS', key(r)], ['CONSUMERS', key(r), group(r)]])
  }
};

const sort: Grammar = {
  fill: ['RPUSH', 'SADD', 'ZADD', 'MSET', 'HSET'],
  commands: {
    RPUSH: (r) => [key(r), ...r.many(1, 5, () => String(r.int(0, 12)))],
    SADD: (r) => [key(r), ...r.many(1, 5, () => String(r.int(0, 12)))],
    ZADD: (r) => [key(r), float(r), String(r.int(0, 12))],
    MSET: (r) => r.many(1, 4, () => [`w_${r.int(0, 12)}`, String(r.int(-9, 9))]).flat(),
    HSET: (r) => [`h_${r.int(0, 12)}`, 'f', String(r.int(-9, 9))],
    // BY is never combined with ALPHA: equal weights would then leave the order undefined.
    SORT: (r) => [
      key(r),
      ...r.pick([[], ['ALPHA'], ['BY', 'w_*'], ['BY', 'h_*->f']]),
      ...r.maybe(0.3, () => limit(r)),
      ...r.maybe(0.4, () => r.many(1, 2, () => ['GET', r.pick(['#', 'w_*', 'h_*->f', 'none'])]).flat()),
      ...r.maybe(0.3, () => [r.pick(['ASC', 'DESC'])]),
      ...r.maybe(0.2, () => ['STORE', key(r)])
    ],
    SORT_RO: (r) => [key(r), ...r.maybe(0.5, () => ['ALPHA']), ...r.maybe(0.3, () => limit(r))],
    LRANGE: (r) => [key(r), '0', '-1']
  }
};

export const DATA_GRAMMARS: Record<string, Grammar> = {
  strings,
  keys: keyspace,
  bitops: bitmaps,
  hyperloglog,
  lists,
  hashes,
  sets,
  'sorted-sets': sortedSets,
  geo,
  streams,
  sort
};

/** `EVAL` body that runs its arguments as one command; replies are judged by that command's rule. */
export const PASS_THROUGH_SCRIPT = 'return redis.call(unpack(ARGV))';

const anyDataCommand: Generate = (r) => {
  const grammar = r.pick(Object.values(DATA_GRAMMARS));
  return drawCommand(grammar, r);
};

const transactions: Grammar = {
  fill: ['MULTI', 'EXEC'],
  commands: {
    MULTI: () => [],
    EXEC: () => [],
    DISCARD: () => [],
    WATCH: (r) => keys(r),
    UNWATCH: () => []
  }
};

const scripting: Grammar = {
  fill: ['EVAL'],
  commands: {
    EVAL: (r) => [PASS_THROUGH_SCRIPT, '0', ...anyDataCommand(r)],
    EVAL_RO: (r) => [PASS_THROUGH_SCRIPT, '0', ...anyDataCommand(r)],
    SCRIPT: (r) => ['EXISTS', 'e0e1f9fabfc9d4800c877a703b823ac0578ff8db', value(r)]
  }
};

export const GRAMMARS: Record<string, Grammar> = { ...DATA_GRAMMARS, transactions, scripting };

/** Families whose commands act on data of any type, so the rest of the traffic comes from everywhere. */
const CROSS_FAMILY = new Set(['transactions', 'scripting']);
const FILL_SHARE = 0.35;
const FOREIGN_SHARE = 0.08;
const MUTATION_SHARE = 0.06;
/** Damaging these could make them random, so only their well-formed variants are used. */
const NEVER_MUTATED = new Set(['SPOP', 'EVAL', 'EVAL_RO']);

function drawCommand(grammar: Grammar, r: Random): string[] {
  const name = r.pick(r.chance(FILL_SHARE) ? grammar.fill : Object.keys(grammar.commands));
  return [name, ...grammar.commands[name]!(r)];
}

/** Breaks a well-formed command: one argument missing, one too many, or one replaced by nonsense. */
function mutate(argv: string[], r: Random): string[] {
  const position = r.int(1, Math.max(1, argv.length - 1));
  const replacement = r.pick([[], [r.pick(BAD_ARGUMENTS)], [argv[position] ?? '', r.pick(BAD_ARGUMENTS)]]);
  return argv.toSpliced(position, 1, ...replacement);
}

export function randomCommand(family: string, r: Random): string[] {
  const foreign = r.chance(CROSS_FAMILY.has(family) ? 0.6 : FOREIGN_SHARE);
  const argv = foreign ? anyDataCommand(r) : drawCommand(GRAMMARS[family]!, r);
  return r.chance(MUTATION_SHARE) && !NEVER_MUTATED.has(argv[0]!) ? mutate(argv, r) : argv;
}

/** Reads that together reveal the complete state of the key pool, whatever each key holds. */
export function auditCommands(): string[][] {
  return [...KEYS, ...LEX_KEYS].flatMap((k) => [
    ['TYPE', k],
    ['GET', k],
    ['LRANGE', k, '0', '-1'],
    ['HGETALL', k],
    ['SMEMBERS', k],
    ['ZRANGE', k, '0', '-1', 'WITHSCORES'],
    ['XRANGE', k, '-', '+'],
    ['PTTL', k]
  ]);
}
