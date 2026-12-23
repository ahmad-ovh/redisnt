import { respArray, respBulk, respInt, type RespValue } from '../../resp/codec.js';
import { compareBytes } from '../bytes.js';
import { RedisError, syntaxError, wrongType } from '../errors.js';
import { intArg, parseFloat64 } from '../numbers.js';
import { RedisList, type RedisValue } from '../values.js';
import { ONE_KEY, withStoreKey, type CommandContext, type DataCommand } from './spec.js';

interface SortOptions {
  descending: boolean;
  alpha: boolean;
  offset: number;
  count: number;
  by?: string;
  get: string[];
  store?: string;
}

function parseOptions(args: string[], readOnly: boolean): SortOptions {
  const out: SortOptions = { descending: false, alpha: false, offset: 0, count: -1, get: [] };
  for (let i = 0; i < args.length; i++) {
    const option = args[i].toUpperCase();
    const left = args.length - i - 1;
    if (option === 'ASC') out.descending = false;
    else if (option === 'DESC') out.descending = true;
    else if (option === 'ALPHA') out.alpha = true;
    else if (option === 'LIMIT' && left >= 2) {
      out.offset = intArg(args[++i]);
      out.count = intArg(args[++i]);
    } else if (option === 'STORE' && left >= 1 && !readOnly) out.store = args[++i];
    else if (option === 'BY' && left >= 1) out.by = args[++i];
    else if (option === 'GET' && left >= 1) out.get.push(args[++i]);
    else throw syntaxError();
  }
  return out;
}

function elementsOf(v: RedisValue | undefined): string[] {
  switch (v?.type) {
    case undefined:
      return [];
    case 'list':
      return [...v.value.items];
    case 'set':
      return [...v.value];
    case 'zset':
      return Array.from(v.value, (entry) => entry.member);
    default:
      throw wrongType();
  }
}

/** `weight_*` names a string key, `object_*->field` a field of a hash. */
function resolve(pattern: string, element: string): { key: string; field?: string } | null {
  const star = pattern.indexOf('*');
  if (star === -1) return null;
  const arrow = pattern.indexOf('->', star + 1);
  const hasField = arrow !== -1 && arrow + 2 < pattern.length;
  const end = hasField ? arrow : pattern.length;
  return {
    key: pattern.slice(0, star) + element + pattern.slice(star + 1, end),
    field: hasField ? pattern.slice(arrow + 2) : undefined
  };
}

function lookUp({ ks }: CommandContext, pattern: string, element: string): string | undefined {
  if (pattern === '#') return element;
  const target = resolve(pattern, element);
  const found = target && ks.readAny(target.key);
  if (!found) return undefined;
  if (target.field === undefined) return found.type === 'string' ? found.value : undefined;
  return found.type === 'hash' ? found.value.get(target.field) : undefined;
}

function toScore(text: string): number {
  const digits = text.replace(/^[ \t\n\v\f\r]+/, '');
  const score = text === '' ? 0 : parseFloat64(digits);
  if (score === null) throw new RedisError("ERR One or more scores can't be converted into double");
  return score;
}

function order(ctx: CommandContext, elements: string[], { by, alpha, descending }: SortOptions): string[] {
  const rows = elements.map((element) => {
    const weight = by === undefined ? element : lookUp(ctx, by, element);
    return { element, weight, score: alpha || weight === undefined ? 0 : toScore(weight) };
  });
  const byWeight = (a?: string, b?: string): number => {
    if (a === undefined || b === undefined) return Number(a !== undefined) - Number(b !== undefined);
    return compareBytes(a, b);
  };
  rows.sort((a, b) => {
    const result = alpha ? byWeight(a.weight, b.weight) : a.score - b.score || compareBytes(a.element, b.element);
    return descending ? -result : result;
  });
  return rows.map((row) => row.element);
}

function sort(ctx: CommandContext, readOnly: boolean): RespValue {
  const { ks } = ctx;
  const [key, ...rest] = ctx.args;
  const options = parseOptions(rest, readOnly);
  const source = ks.readAny(key);
  const elements = elementsOf(source);

  // Patterns name a key per element. Asking for all of them at once saves a restart for each.
  const patterns = [...(options.by === undefined ? [] : [options.by]), ...options.get];
  const targets = patterns.flatMap((p) => elements.flatMap((element) => resolve(p, element)?.key ?? []));
  if (targets.length > 0) ks.claim(new Set(targets), 'shared', true);

  const constant = options.by !== undefined && !options.by.includes('*');
  let sorted: string[];
  if (constant && source?.type === 'set' && (options.store !== undefined || ctx.inScript)) {
    sorted = order(ctx, elements, { ...options, by: undefined, alpha: true });
  } else if (constant) {
    sorted = options.descending && source?.type !== 'set' ? elements.reverse() : elements;
  } else {
    sorted = order(ctx, elements, options);
  }

  const start = Math.max(0, options.offset);
  const page = sorted.slice(start, options.count < 0 ? undefined : start + options.count);
  const found = options.get.length === 0 ? page : page.flatMap((element) => options.get.map((p) => lookUp(ctx, p, element)));
  if (options.store === undefined) return respArray(found.map((value) => respBulk(value ?? null)));

  if (found.length === 0) {
    ks.delete(options.store);
  } else {
    const list = new RedisList();
    list.replace(found.map((value) => value ?? ''));
    ks.put(options.store, { type: 'list', value: list });
  }
  return respInt(found.length);
}

export const sortCommands: DataCommand[] = [
  { name: 'SORT', arity: -2, flags: ['write', 'denyoom', 'movablekeys'], keys: withStoreKey(/^store$/i, 2), run: (ctx) => sort(ctx, false) },
  {
    name: 'SORT_RO',
    arity: -2,
    flags: ['readonly', 'movablekeys'],
    keys: ONE_KEY,
    run: (ctx) => sort(ctx, true)
  }
];
