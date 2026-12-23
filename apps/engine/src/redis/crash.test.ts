import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRoomBlueprint } from '@redisnt/shared';
import { SimulatedWorkerPool } from '../simulation/simulatedWorkerPool.js';
import type { PhysicalStorageDriver, SlotMutation } from '../storage/storageInterface.js';
import { RedisDatabase } from './databaseInstance.js';

const DB_ID = 'crash-test';

/** Stands in for `kill -9`: after `budget` item moves, nothing the engine does reaches the world. */
class DyingDriver {
  moves = 0;
  constructor(
    private readonly pool: SimulatedWorkerPool,
    private readonly budget: number
  ) {}

  asDriver(): PhysicalStorageDriver {
    return new Proxy(this.pool, {
      get: (pool, property) => {
        if (property === 'mutateContainer') return this.mutate;
        const value = Reflect.get(pool, property) as unknown;
        return typeof value === 'function' ? value.bind(pool) : value;
      }
    });
  }

  private readonly mutate: PhysicalStorageDriver['mutateContainer'] = async (id, ctx, mutator) => {
    let died = false;
    const res = await this.pool.mutateContainer(id, ctx, (slots) => {
      const { mutations, result } = mutator(slots);
      const allowed: SlotMutation[] = mutations.slice(0, Math.max(0, this.budget - this.moves));
      died = allowed.length < mutations.length || this.moves >= this.budget;
      this.moves += allowed.length;
      return { mutations: allowed, result };
    });
    // A dead process never hears back from its bots.
    return died ? new Promise<never>(() => {}) : res;
  };
}

function open(driver: PhysicalStorageDriver): RedisDatabase {
  const now = Date.now();
  return new RedisDatabase({
    dbId: DB_ID,
    regionIndex: 0,
    blueprint: buildRoomBlueprint(0),
    createdAt: now,
    expiresAt: now + 86_400_000,
    driver
  });
}

async function run(db: RedisDatabase, line: string): Promise<string> {
  return (await db.executeCli(line)).trace.formattedResult;
}

async function contents(db: RedisDatabase, keys: string[]): Promise<string> {
  return Promise.all(keys.map((key) => run(db, `GET ${key}`))).then((values) => values.join(' | '));
}

const LONG = 'x'.repeat(4000);
const scenarios: Array<{ name: string; before: string[]; commit: string[]; keys: string[] }> = [
  {
    name: 'MSET over several chests',
    before: ['MSET a old b old c old d old'],
    commit: ['MSET a new b new c new d new'],
    keys: ['a', 'b', 'c', 'd']
  },
  {
    name: 'a transaction with a counter and a new key',
    before: ['SET balance 10', 'SET log empty'],
    commit: ['MULTI', 'DECR balance', 'SET log spent', 'SET receipt 1', 'EXEC'],
    keys: ['balance', 'log', 'receipt']
  },
  {
    name: 'a long value that moves into a book',
    before: ['SET essay short'],
    commit: [`SET essay ${LONG}`],
    keys: ['essay']
  },
  {
    name: 'a long value replaced by a short one',
    before: [`SET essay ${LONG}`],
    commit: ['SET essay short'],
    keys: ['essay']
  }
];

for (const { name, before, commit, keys } of scenarios) {
  test(`killed at every single item move: ${name}`, async () => {
    let outcomes = { old: 0, new: 0 };
    for (let budget = 0; ; budget++) {
      const pool = new SimulatedWorkerPool({ speed: Infinity });
      const setup = open(pool);
      await setup.provision();
      for (const line of before) await run(setup, line);
      const oldState = await contents(setup, keys);
      await new Promise((resolve) => setImmediate(resolve));

      const dying = new DyingDriver(pool, budget);
      const victim = open(dying.asDriver());
      await victim.reconstructFromMinecraft();
      const finished = (async () => {
        for (const line of commit) await run(victim, line);
        return true;
      })();
      const survived = await Promise.race([finished, new Promise<false>((r) => setTimeout(() => r(false), 60))]);

      const reborn = open(pool);
      await reborn.reconstructFromMinecraft();
      const state = await contents(reborn, keys);
      const reference = new SimulatedWorkerPool({ speed: Infinity });
      const ideal = open(reference);
      await ideal.provision();
      for (const line of [...before, ...commit]) await run(ideal, line);
      const newState = await contents(ideal, keys);

      assert.ok(state === oldState || state === newState, `torn after ${budget} moves: ${state.slice(0, 200)}`);
      if (survived) assert.equal(state, newState, 'an acknowledged commit was lost');
      outcomes[state === newState ? 'new' : 'old']++;
      if (survived && dying.moves < budget) break;
      assert.ok(budget < 100, 'never finished');
    }
    assert.ok(outcomes.old > 0 && outcomes.new > 0, JSON.stringify(outcomes));
  });
}

test('recovery survives chests that do not open at the first try', async () => {
  const pool = new SimulatedWorkerPool({ speed: Infinity });
  const before = open(pool);
  await before.provision();
  await run(before, 'MSET a 1 b 2 c 3');
  const jammed = new Set<string>();
  const flaky = new Proxy(pool, {
    get: (target, property) => {
      const value = Reflect.get(target, property) as unknown;
      if (property === 'readContainer') {
        return async (id: string, ctx: Parameters<PhysicalStorageDriver['readContainer']>[1]) => {
          if (!jammed.has(id)) {
            jammed.add(id);
            throw new Error(`Timed out opening ${id}`);
          }
          return target.readContainer(id, ctx);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  const after = open(flaky);
  assert.equal((await after.reconstructFromMinecraft()).recoveredKeys, 3);
  assert.equal(await contents(after, ['a', 'b', 'c']), '"1" | "2" | "3"');
});
