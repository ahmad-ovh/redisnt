/**
 * Decides whether two replies are equivalent.
 *
 * The default is byte-for-byte equality including error text. Every relaxation is listed in
 * `ruleFor`, and exists only because real Redis itself does not promise the relaxed detail.
 * Errors are never relaxed.
 */
import { formatReply, isAggregate, isScalar, type Reply } from './resp.js';

export type Rule = (expected: Reply, actual: Reply) => boolean;
export type RuleName = 'exact' | 'unordered' | 'pairs' | 'shape';

/** Slack for clocks: scheduling jitter between the two servers, and whole-second rounding. */
const TOLERANCE_MS = 1_500;
/** Integers above this are Unix times in milliseconds (2001 onwards), not counters. */
const EPOCH_MS_FLOOR = 1e12;

let clockSkewMs = 0;
/** The servers may run on machines whose clocks disagree; absolute times are allowed that much more. */
export function setClockSkew(ms: number): void {
  clockSkewMs = Math.abs(ms);
}

const sorted = (replies: readonly Reply[]): string[] => replies.map(formatReply).sort();
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

function pairUp(items: readonly Reply[]): Reply[] {
  const pairs: Reply[] = [];
  for (let i = 0; i < items.length; i += 2) pairs.push({ type: 'array', items: items.slice(i, i + 2) });
  return pairs;
}

/** RESP3 sets and maps are unordered by definition, whatever the command. */
export const exact: Rule = (expected, actual) => {
  if (!isAggregate(expected) || !isAggregate(actual)) return formatReply(expected) === formatReply(actual);
  if (expected.type !== actual.type || expected.items.length !== actual.items.length) return false;
  if (expected.type === 'set') return sameList(sorted(expected.items), sorted(actual.items));
  if (expected.type === 'map') return sameList(sorted(pairUp(expected.items)), sorted(pairUp(actual.items)));
  return expected.items.every((item, index) => exact(item, actual.items[index]!));
};

const unordered: Rule = (expected, actual) =>
  isAggregate(expected) && isAggregate(actual)
    ? expected.type === actual.type && sameList(sorted(expected.items), sorted(actual.items))
    : exact(expected, actual);

/** A flat field/value list whose pairs may come in any order. */
const pairs: Rule = (expected, actual) =>
  expected.type === 'array' && actual.type === 'array'
    ? sameList(sorted(pairUp(expected.items)), sorted(pairUp(actual.items)))
    : exact(expected, actual);

/** Same types and sizes, any values. */
const shape: Rule = (expected, actual) => {
  if (expected.type !== actual.type) return false;
  if (expected.type === 'error') return exact(expected, actual);
  if (!isAggregate(expected) || !isAggregate(actual)) return true;
  return expected.items.length === actual.items.length && expected.items.every((item, i) => shape(item, actual.items[i]!));
};

/** Same type only, for reports whose very length depends on the server. */
const sameType: Rule = (expected, actual) =>
  expected.type === 'error' ? exact(expected, actual) : expected.type === actual.type;

/** A page for a cursor the server never handed out: well formed, but its content is undefined. */
const anyPage: Rule = (expected, actual) => tuple(sameType, sameType)(expected, actual);

const near =
  (tolerance: () => number): Rule =>
  (expected, actual) => {
    if (expected.type !== 'integer' || actual.type !== 'integer') return exact(expected, actual);
    const [a, b] = [Number(expected.value), Number(actual.value)];
    // Negative values are status codes (-1 no expiry, -2 no key), not times.
    return a < 0 || b < 0 ? a === b : Math.abs(a - b) <= tolerance();
  };

const nearMs = near(() => TOLERANCE_MS + clockSkewMs);
const nearSeconds = near(() => Math.ceil((TOLERANCE_MS + clockSkewMs) / 1_000));

/** Applies one rule per position; positions without a rule are exact. */
const tuple =
  (...rules: Array<Rule | undefined>): Rule =>
  (expected, actual) =>
    isAggregate(expected) && isAggregate(actual)
      ? expected.type === actual.type &&
        expected.items.length === actual.items.length &&
        expected.items.every((item, i) => (rules[i] ?? exact)(item, actual.items[i]!))
      : exact(expected, actual);

const each =
  (rule: Rule): Rule =>
  (expected, actual) =>
    isAggregate(expected) ? tuple(...expected.items.map(() => rule))(expected, actual) : exact(expected, actual);

/** Exact except for the values that follow the given field names, at any depth. */
function withFields(fields: Record<string, Rule>): Rule {
  const rule: Rule = (expected, actual) => {
    if (!isAggregate(expected) || !isAggregate(actual)) {
      const isTime = expected.type === 'integer' && Number(expected.value) > EPOCH_MS_FLOOR;
      return isTime ? nearMs(expected, actual) : exact(expected, actual);
    }
    return tuple(
      ...expected.items.map((_, i) => {
        const label = expected.items[i - 1];
        return (label && isScalar(label) && fields[label.value]) || rule;
      })
    )(expected, actual);
  };
  return rule;
}

const XINFO_FIELDS = { idle: nearMs, 'radix-tree-keys': shape, 'radix-tree-nodes': shape };

const NAMED: Record<RuleName, Rule> = { exact, unordered, pairs, shape };

/** Set algebra and enumeration: Redis documents no order. */
const UNORDERED = new Set(['SMEMBERS', 'SINTER', 'SUNION', 'SDIFF', 'HKEYS', 'HVALS', 'KEYS']);
/** Random by definition. */
const RANDOM = new Set(['SPOP', 'SRANDMEMBER', 'HRANDFIELD', 'ZRANDMEMBER', 'RANDOMKEY']);
/** Facts about the running process, its clock or its replication history. */
const PROCESS_FACTS = new Set(['TIME', 'LASTSAVE', 'DUMP', 'ROLE']);
const PROCESS_REPORTS = new Set(['INFO', 'MEMORY', 'SLOWLOG', 'LATENCY', 'LOLWUT']);

const GEO_SEARCHES = new Set(['GEOSEARCH', 'GEORADIUS', 'GEORADIUS_RO', 'GEORADIUSBYMEMBER', 'GEORADIUSBYMEMBER_RO']);

export function ruleFor(argv: readonly string[]): Rule {
  const upper = argv.map((arg) => arg.toUpperCase());
  const [name = '', sub = ''] = upper;

  if (UNORDERED.has(name)) return unordered;
  if (RANDOM.has(name) || PROCESS_FACTS.has(name)) return shape;
  if (PROCESS_REPORTS.has(name)) return sub === 'HELP' ? exact : sameType;
  // Without a requested order, geo replies follow internal geohash cells.
  if (GEO_SEARCHES.has(name)) return upper.some((a) => a === 'ASC' || a === 'DESC' || a === 'COUNT') ? exact : unordered;

  switch (name) {
    case 'HGETALL':
      return pairs;
    case 'SCAN':
      return argv[1] === '0' ? tuple(exact, unordered) : anyPage;
    case 'SSCAN':
      return argv[2] === '0' ? tuple(exact, unordered) : anyPage;
    case 'HSCAN':
    case 'ZSCAN':
      return argv[2] === '0' ? tuple(exact, pairs) : anyPage;
    case 'TTL':
    case 'EXPIRETIME':
      return nearSeconds;
    case 'PTTL':
    case 'PEXPIRETIME':
      return nearMs;
    case 'XADD':
      return argv.includes('*') ? shape : exact;
    case 'XPENDING':
      // The extended form carries idle milliseconds: [id, consumer, idle, deliveries].
      return argv.length > 3 ? each(tuple(exact, exact, nearMs, exact)) : exact;
    case 'XINFO':
      return withFields(XINFO_FIELDS);
    case 'HELLO':
      return withFields({ id: shape });
    case 'CONFIG':
      return sub === 'GET' ? pairs : exact;
    case 'PUBSUB':
      return sub.endsWith('CHANNELS') ? unordered : exact;
    case 'OBJECT':
      return sub === 'IDLETIME' ? nearSeconds : exact;
    case 'CLIENT':
      return ['ID', 'INFO', 'LIST'].includes(sub) ? shape : exact;
    case 'COMMAND':
      return sub === 'LIST' ? unordered : exact;
    case 'ACL':
      return sub === 'CAT' ? unordered : sub === 'GENPASS' ? shape : exact;
    default:
      return exact;
  }
}

export const namedRule = (name: RuleName): Rule => NAMED[name];
export const isRuleName = (name: string): name is RuleName => name in NAMED;

/** A malformed `DISCARD x` leaves the transaction open; a malformed `EXEC x` aborts it. */
const endsTransaction = (reply: Reply): boolean => reply.type !== 'error' || reply.value.startsWith('EXECABORT');

/**
 * Tracks MULTI on one connection, so that each element of an EXEC reply is judged by the rule of
 * the command that produced it.
 */
export class RuleTracker {
  private queued: Rule[] | undefined;

  /** The rule for this command's reply. `expected` is the reference reply, which decides the state. */
  next(argv: readonly string[], expected: Reply, override?: Rule): Rule {
    const name = argv[0]?.toUpperCase();
    const own = override ?? ruleFor(argv);
    if (this.queued && expected.type === 'simple' && expected.value === 'QUEUED') {
      this.queued.push(own);
      return exact;
    }
    if (name === 'MULTI' && expected.type === 'simple') {
      this.queued = [];
      return exact;
    }
    if (this.queued && (name === 'EXEC' || name === 'DISCARD' || name === 'RESET') && endsTransaction(expected)) {
      const rules = this.queued;
      this.queued = undefined;
      return name === 'EXEC' ? tuple(...rules) : exact;
    }
    return own;
  }
}
