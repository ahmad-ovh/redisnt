import { setTimeout as sleep } from 'node:timers/promises';
import { exact, namedRule, RuleTracker, setClockSkew } from './compare.js';
import { Connection, type Endpoint } from './connection.js';
import { formatCommand, formatReply, isAggregate, isScalar, type Reply } from './resp.js';
import type { Scenario, Step } from './scenario.js';

/** How long a server gets to act on a command nobody waits for, such as a blocking pop. */
const SETTLE_MS = 40;
const SILENCE_MS = 100;
const PUSH_TIMEOUT_MS = 2_000;
/** Enough for any corpus collection; a server that never returns cursor 0 must not hang the run. */
const MAX_SCAN_ROUNDS = 10_000;

/** The server under test, and the one that defines correct behaviour. */
export interface Servers {
  redis: Endpoint;
  engine: Endpoint;
}

export interface Mismatch {
  family: string;
  /** Where it happened: scenario name, or seed and episode. */
  origin: string;
  command: string;
  redis: string;
  engine: string;
  /** Commands that reproduce it from an empty server. Only fuzzing produces these. */
  reproduction?: string[];
}

/** The same client connected to both servers. */
export class Pair {
  readonly rules = new RuleTracker();

  private constructor(
    readonly redis: Connection,
    readonly engine: Connection
  ) {}

  static async open(servers: Servers): Promise<Pair> {
    return new Pair(...(await Promise.all([Connection.open(servers.redis), Connection.open(servers.engine)])));
  }

  both<T>(action: (connection: Connection) => Promise<T>): Promise<[redis: T, engine: T]> {
    return Promise.all([action(this.redis), action(this.engine)]);
  }

  call(...argv: string[]): Promise<[Reply, Reply]> {
    return this.both((connection) => connection.call(...argv));
  }

  send(...commands: ReadonlyArray<readonly string[]>): void {
    this.redis.send(...commands);
    this.engine.send(...commands);
  }

  close(): void {
    this.redis.close();
    this.engine.close();
  }
}

export async function flushBoth(servers: Servers): Promise<void> {
  const pair = await Pair.open(servers);
  await pair.call('FLUSHALL');
  pair.close();
}

export async function measureClockSkew(servers: Servers): Promise<void> {
  const pair = await Pair.open(servers);
  const [redis, engine] = await pair.call('TIME');
  pair.close();
  if (!isAggregate(redis) || !isAggregate(engine)) return;
  const toMs = (items: Reply[]): number => {
    const [seconds, micros] = items.map((item) => (isScalar(item) ? Number(item.value) : 0));
    return seconds! * 1_000 + micros! / 1_000;
  };
  setClockSkew(toMs(redis.items) - toMs(engine.items));
}

/** Follows a SCAN family cursor to the end; the result is the set of everything returned. */
async function iterate(connection: Connection, argv: readonly string[]): Promise<Reply> {
  const cursorIndex = argv[0]!.toUpperCase() === 'SCAN' ? 1 : 2;
  const stride = /^[HZ]SCAN$/i.test(argv[0]!) ? 2 : 1;
  const seen = new Map<string, Reply>();
  const request = [...argv];
  for (let round = 0; round < MAX_SCAN_ROUNDS; round += 1) {
    const reply = await connection.call(...request);
    if (!isAggregate(reply)) return reply;
    const [cursor, batch] = reply.items;
    if (!cursor || !isScalar(cursor) || !batch || !isAggregate(batch)) return reply;
    for (let i = 0; i < batch.items.length; i += stride) {
      const entry: Reply = { type: 'array', items: batch.items.slice(i, i + stride) };
      seen.set(formatReply(entry), entry);
    }
    if (cursor.value === '0') return { type: 'set', items: [...seen.values()] };
    request[cursorIndex] = cursor.value;
  }
  return { type: 'no-reply' };
}

/** Plays one step on both servers. Returns the two replies when they are not equivalent. */
async function playStep(step: Step, clientFor: (name: string) => Promise<Pair>): Promise<[Reply, Reply] | undefined> {
  if (step.kind === 'sleep') {
    await sleep(step.ms);
    return undefined;
  }
  const client = await clientFor(step.client);
  switch (step.kind) {
    case 'receive': {
      const replies = await client.both((connection) => connection.next(PUSH_TIMEOUT_MS));
      // A corpus that awaits a reply Redis never sends is itself wrong, so silence never passes.
      return exact(...replies) && replies[0].type !== 'no-reply' ? undefined : replies;
    }
    case 'silence': {
      const replies = await client.both((connection) => connection.next(SILENCE_MS));
      return exact(...replies) ? undefined : replies;
    }
    case 'iterate': {
      const replies = await client.both((connection) => iterate(connection, step.argv));
      return namedRule('unordered')(...replies) ? undefined : replies;
    }
    case 'command': {
      if (step.background) {
        client.send(step.argv);
        await sleep(SETTLE_MS);
        return undefined;
      }
      const replies = await client.call(...step.argv);
      return client.rules.next(step.argv, replies[0], step.rule)(...replies) ? undefined : replies;
    }
  }
}

export interface ScenarioResult {
  /** Every comparison the scenario contains, including those not reached after a lost reply. */
  checks: number;
  passed: number;
  mismatches: Mismatch[];
}

const isCheck = (step: Step): boolean => step.kind !== 'sleep' && !(step.kind === 'command' && step.background);

/** Plays a scenario on empty servers with fresh connections, comparing after every step. */
export async function playScenario(servers: Servers, family: string, scenario: Scenario): Promise<ScenarioResult> {
  await flushBoth(servers);
  const clients = new Map<string, Pair>();
  const clientFor = async (name: string): Promise<Pair> => {
    const client = clients.get(name) ?? (await Pair.open(servers));
    clients.set(name, client);
    return client;
  };

  const mismatches: Mismatch[] = [];
  let passed = 0;
  try {
    for (const { source, step } of scenario.steps) {
      const different = await playStep(step, clientFor);
      if (!different) {
        if (isCheck(step)) passed += 1;
        continue;
      }
      const [redis, engine] = different.map(formatReply) as [string, string];
      const command = 'argv' in step ? formatCommand(step.argv) : source;
      mismatches.push({ family, origin: scenario.name, command, redis, engine });
      // Once a reply is missing, later replies would be matched to the wrong commands.
      if (different.some((reply) => reply.type === 'no-reply' || reply.type === 'closed')) break;
    }
  } finally {
    for (const client of clients.values()) client.close();
  }
  return { checks: scenario.steps.filter(({ step }) => isCheck(step)).length, passed, mismatches };
}
