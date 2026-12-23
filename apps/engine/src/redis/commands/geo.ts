import { RESP_NULL, RESP_NULL_ARRAY, respArray, respBulk, respInt, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import {
  distanceBetween,
  distanceInside,
  geohashText,
  LATITUDE,
  LONGITUDE,
  positionOf,
  rangesCovering,
  scoreOf,
  type Position,
  type Shape
} from '../geohash.js';
import { floatArg, int64Arg } from '../numbers.js';
import { SortedSet } from '../sortedSet.js';
import { sortedSetCommands } from './sortedSets.js';
import { ONE_KEY, withStoreKey, type CommandContext, type DataCommand } from './spec.js';

const METERS_PER_UNIT: Record<string, number> = { M: 1, KM: 1000, FT: 0.3048, MI: 1609.34 };

function unitArg(raw: string | undefined): number {
  const meters = METERS_PER_UNIT[raw?.toUpperCase() ?? ''];
  if (!meters) throw new RedisError('ERR unsupported unit provided. please use M, KM, FT, MI');
  return meters;
}

const plain = (n: number): string => (Number.isFinite(n) ? n.toFixed(6) : n > 0 ? 'inf' : '-inf');

function positionArg(rawLongitude: string, rawLatitude: string): Position {
  const longitude = floatArg(rawLongitude);
  const latitude = floatArg(rawLatitude);
  const inside =
    longitude >= LONGITUDE.min && longitude <= LONGITUDE.max && latitude >= LATITUDE.min && latitude <= LATITUDE.max;
  if (!inside) throw new RedisError(`ERR invalid longitude,latitude pair ${plain(longitude)},${plain(latitude)}`);
  return { longitude, latitude };
}

function circleArg(rawRadius: string, unit: string): Shape {
  const radius = floatArg(rawRadius, new RedisError('ERR need numeric radius'));
  if (radius < 0) throw new RedisError('ERR radius cannot be negative');
  return { kind: 'circle', radius, metersPerUnit: unitArg(unit) };
}

function boxArg(rawWidth: string, rawHeight: string, unit: string): Shape {
  const width = floatArg(rawWidth, new RedisError('ERR need numeric width'));
  const height = floatArg(rawHeight, new RedisError('ERR need numeric height'));
  if (width < 0 || height < 0) throw new RedisError('ERR height or width cannot be negative');
  return { kind: 'box', width, height, metersPerUnit: unitArg(unit) };
}

function memberPosition(zset: SortedSet, member: string): Position {
  const score = zset.score(member);
  if (score === undefined) throw new RedisError('ERR could not decode requested zset member');
  return positionOf(score);
}

const digits = (n: number): RespValue => ({ kind: 'double', value: n, text: n.toFixed(17).replace(/\.?0+$/, '') });
const coordinates = ({ longitude, latitude }: Position): RespValue => respArray([digits(longitude), digits(latitude)]);
const distanceReply = (n: number): RespValue => respBulk(n.toFixed(4));

// ---------------------------------------------------------------- single places

const zadd = sortedSetCommands.find((command) => command.name === 'ZADD')!;

/** A place is a sorted set member whose score is its geohash, so this is ZADD with other arguments. */
function geoadd(ctx: CommandContext): RespValue {
  const [key, ...rest] = ctx.args;
  const firstPlace = rest.findIndex((arg) => !['NX', 'XX', 'CH'].includes(arg.toUpperCase()));
  const options = firstPlace === -1 ? rest : rest.slice(0, firstPlace);
  const places = rest.slice(options.length);
  const has = (option: string) => options.some((given) => given.toUpperCase() === option);
  if (places.length % 3 !== 0 || (has('NX') && has('XX'))) throw syntaxError();
  const scored: string[] = [];
  for (let i = 0; i < places.length; i += 3) {
    scored.push(String(scoreOf(positionArg(places[i], places[i + 1]))), places[i + 2]);
  }
  return ctx.call(zadd, ['ZADD', key, ...options, ...scored], ctx.session.protocol);
}

const perMember =
  (missing: RespValue, describe: (position: Position) => RespValue) =>
  ({ args: [key, ...members], ks }: CommandContext): RespValue => {
    const zset = ks.read(key, 'zset');
    return respArray(
      members.map((member) => {
        const score = zset?.score(member);
        return score === undefined ? missing : describe(positionOf(score));
      })
    );
  };

function geodist({ args: [key, from, to, unit, ...extra], ks }: CommandContext): RespValue {
  if (extra.length > 0) throw syntaxError();
  const metersPerUnit = unit === undefined ? 1 : unitArg(unit);
  const zset = ks.read(key, 'zset');
  const [a, b] = [zset?.score(from), zset?.score(to)];
  if (a === undefined || b === undefined) return RESP_NULL;
  return distanceReply(distanceBetween(positionOf(a), positionOf(b)) / metersPerUnit);
}

// ---------------------------------------------------------------- searching

interface Search {
  center?: Position;
  shape?: Shape;
  withDistance: boolean;
  withHash: boolean;
  withCoordinates: boolean;
  order: 'none' | 'asc' | 'desc';
  count: number;
  any: boolean;
  store?: string;
  storeDistance: boolean;
}

interface Variant {
  source: number;
  /** Where the options start in argv. */
  options: number;
  from: 'coordinates' | 'member' | 'options';
  store: 'option' | 'argument' | 'never';
}

function parseSearch(argv: string[], zset: SortedSet | undefined, variant: Variant): Search {
  const search: Search = {
    withDistance: false,
    withHash: false,
    withCoordinates: false,
    order: 'none',
    count: 0,
    any: false,
    storeDistance: false,
    store: variant.store === 'argument' ? argv[1] : undefined
  };
  if (variant.from === 'coordinates') {
    search.center = positionArg(argv[2], argv[3]);
    search.shape = circleArg(argv[4], argv[5]);
  } else if (variant.from === 'member' && zset) {
    search.center = memberPosition(zset, argv[2]);
    search.shape = circleArg(argv[3], argv[4]);
  }

  const free = variant.from === 'options';
  let from: 'member' | 'coordinates' | undefined;
  let by: 'radius' | 'box' | undefined;
  for (let i = variant.options; i < argv.length; i++) {
    const option = argv[i].toUpperCase();
    const left = argv.length - i - 1;
    if (option === 'WITHDIST') search.withDistance = true;
    else if (option === 'WITHHASH') search.withHash = true;
    else if (option === 'WITHCOORD') search.withCoordinates = true;
    else if (option === 'ANY') search.any = true;
    else if (option === 'ASC') search.order = 'asc';
    else if (option === 'DESC') search.order = 'desc';
    else if (option === 'COUNT' && left >= 1) {
      const count = int64Arg(argv[++i]);
      if (count <= 0n) throw new RedisError('ERR COUNT must be > 0');
      search.count = Number(count);
    } else if ((option === 'STORE' || option === 'STOREDIST') && left >= 1 && variant.store === 'option') {
      search.store = argv[++i];
      search.storeDistance = option === 'STOREDIST';
    } else if (option === 'STOREDIST' && variant.store === 'argument') search.storeDistance = true;
    else if (option === 'FROMMEMBER' && left >= 1 && free && from !== 'coordinates') {
      from = 'member';
      i++;
      if (zset) search.center = memberPosition(zset, argv[i]);
    } else if (option === 'FROMLONLAT' && left >= 2 && free && from !== 'member') {
      from = 'coordinates';
      search.center = positionArg(argv[i + 1], argv[i + 2]);
      i += 2;
    } else if (option === 'BYRADIUS' && left >= 2 && free && by !== 'box') {
      by = 'radius';
      search.shape = circleArg(argv[i + 1], argv[i + 2]);
      i += 2;
    } else if (option === 'BYBOX' && left >= 3 && free && by !== 'radius') {
      by = 'box';
      search.shape = boxArg(argv[i + 1], argv[i + 2], argv[i + 3]);
      i += 3;
    } else throw syntaxError();
  }

  if (search.store !== undefined && (search.withDistance || search.withHash || search.withCoordinates)) {
    const what = variant.store === 'argument' ? 'GEOSEARCHSTORE' : 'STORE option in GEORADIUS';
    throw new RedisError(`ERR ${what} is not compatible with WITHDIST, WITHHASH and WITHCOORD options`);
  }
  if (free && !from) {
    throw new RedisError(`ERR exactly one of FROMMEMBER or FROMLONLAT can be specified for ${argv[0]}`);
  }
  if (free && !by) throw new RedisError(`ERR exactly one of BYRADIUS and BYBOX can be specified for ${argv[0]}`);
  if (search.any && search.count === 0) throw new RedisError('ERR the ANY argument requires COUNT argument');
  return search;
}

interface Hit {
  member: string;
  score: number;
  position: Position;
  meters: number;
}

function findHits(zset: SortedSet, center: Position, shape: Shape, limit: number): Hit[] {
  const hits: Hit[] = [];
  for (const { min, max } of rangesCovering(shape, center)) {
    for (let rank = zset.countWhile((e) => e.score < min); hits.length < limit; rank++) {
      const entry = zset.at(rank);
      if (!entry || entry.score >= max) break;
      const position = positionOf(entry.score);
      const meters = distanceInside(shape, center, position);
      if (meters !== null) hits.push({ ...entry, position, meters });
    }
  }
  return hits;
}

const search =
  (variant: Variant) =>
  ({ argv, ks }: CommandContext): RespValue => {
    const zset = ks.read(argv[variant.source], 'zset');
    const { center, shape, count, any, store, storeDistance, ...show } = parseSearch(argv, zset, variant);
    let hits: Hit[] = [];
    if (zset) {
      hits = findHits(zset, center!, shape!, any ? count : Infinity);
      const order = show.order === 'none' && count > 0 && !any ? 'asc' : show.order;
      if (order !== 'none') hits.sort((a, b) => (order === 'asc' ? a.meters - b.meters : b.meters - a.meters));
      if (count > 0) hits = hits.slice(0, count);
    }
    const distance = (hit: Hit): number => hit.meters / shape!.metersPerUnit;

    if (store !== undefined) {
      if (hits.length === 0) ks.delete(store);
      else {
        const value = new SortedSet(hits.map((hit) => [hit.member, storeDistance ? distance(hit) : hit.score]));
        ks.put(store, { type: 'zset', value });
      }
      return respInt(hits.length);
    }
    const plainMembers = !show.withDistance && !show.withHash && !show.withCoordinates;
    return respArray(
      hits.map((hit) => {
        if (plainMembers) return respBulk(hit.member);
        return respArray([
          respBulk(hit.member),
          ...(show.withDistance ? [distanceReply(distance(hit))] : []),
          ...(show.withHash ? [respInt(asInt64(hit.score))] : []),
          ...(show.withCoordinates ? [coordinates(hit.position)] : [])
        ]);
      })
    );
  };

const asInt64 = (score: number): bigint => (Math.abs(score) < 2 ** 63 ? BigInt(Math.trunc(score)) : -(2n ** 63n));

const BY_COORDINATES = { source: 1, options: 6, from: 'coordinates' } as const;
const BY_MEMBER = { source: 1, options: 5, from: 'member' } as const;
const HOME = { home: 'zset' } as const;

export const geoCommands: DataCommand[] = [
  { ...HOME, name: 'GEOADD', arity: -5, flags: ['write', 'denyoom'], keys: ONE_KEY, run: geoadd },
  { ...HOME, name: 'GEOPOS', arity: -2, flags: ['readonly'], keys: ONE_KEY, run: perMember(RESP_NULL_ARRAY, coordinates) },
  {
    ...HOME,
    name: 'GEOHASH',
    arity: -2,
    flags: ['readonly'],
    keys: ONE_KEY,
    run: perMember(RESP_NULL, (position) => respBulk(geohashText(position)))
  },
  { ...HOME, name: 'GEODIST', arity: -4, flags: ['readonly'], keys: ONE_KEY, run: geodist },
  {
    ...HOME,
    name: 'GEOSEARCH',
    arity: -7,
    flags: ['readonly'],
    keys: ONE_KEY,
    run: search({ source: 1, options: 2, from: 'options', store: 'never' })
  },
  {
    ...HOME,
    name: 'GEOSEARCHSTORE',
    arity: -8,
    flags: ['write', 'denyoom'],
    keys: { first: 1, last: 2, step: 1 },
    run: search({ source: 2, options: 3, from: 'options', store: 'argument' })
  },
  {
    ...HOME,
    name: 'GEORADIUS',
    arity: -6,
    flags: ['write', 'denyoom', 'movablekeys'],
    keys: withStoreKey(/^store(dist)?$/i, 6),
    run: search({ ...BY_COORDINATES, store: 'option' })
  },
  {
    ...HOME,
    name: 'GEORADIUS_RO',
    arity: -6,
    flags: ['readonly'],
    keys: ONE_KEY,
    run: search({ ...BY_COORDINATES, store: 'never' })
  },
  {
    ...HOME,
    name: 'GEORADIUSBYMEMBER',
    arity: -5,
    flags: ['write', 'denyoom', 'movablekeys'],
    keys: withStoreKey(/^store(dist)?$/i, 5),
    run: search({ ...BY_MEMBER, store: 'option' })
  },
  {
    ...HOME,
    name: 'GEORADIUSBYMEMBER_RO',
    arity: -5,
    flags: ['readonly'],
    keys: ONE_KEY,
    run: search({ ...BY_MEMBER, store: 'never' })
  }
];
