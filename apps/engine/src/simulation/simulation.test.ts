import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerToClientMessage, WorkerSnapshot } from '@redisnt/shared';
import nbt from 'prismarine-nbt';
import { encodeRecordToItem, type StoredRecordEnvelope } from '../storage/itemCodec.js';
import browserNbt from './browserNbt.js';
import { DemoEngine, DemoEngineError, type DemoStorage } from './demoEngine.js';

class MemoryStorage implements DemoStorage {
  value: string | null = null;
  load() {
    return this.value;
  }
  save(value: string) {
    this.value = value;
  }
  clear() {
    this.value = null;
  }
}

async function openRoom(storage = new MemoryStorage(), speed = Infinity) {
  const engine = new DemoEngine({ storage, speed });
  const { dbId } = await engine.provision();
  const frames: ServerToClientMessage[] = [];
  await new Promise<void>((resolve) => {
    void engine.subscribe(dbId, (raw) => {
      const msg = JSON.parse(raw) as ServerToClientMessage;
      frames.push(msg);
      if (msg.type !== 'status_update' && msg.type !== 'snapshot') return;
      if ((msg.payload as { status?: string }).status === 'ready') resolve();
    });
  });
  const run = async (command: string) => (await engine.command(dbId, command)).formatted;
  return { engine, storage, dbId, frames, run };
}

test('browser NBT shim matches prismarine-nbt for every stored item shape', () => {
  const base = { v: 1, key: 'k', rev: 1 } as const;
  const records: StoredRecordEnvelope[] = [
    { ...base, kind: 'string', type: 'string', value: 'héllo "x"', exp: Date.now() },
    { ...base, kind: 'overflow_book', type: 'string', value: 'x'.repeat(9000) },
    { ...base, kind: 'hash_field', type: 'hash', field: 'f', value: 'v' }
  ];
  for (const rec of records) {
    const { nbtData } = encodeRecordToItem(rec);
    assert.deepEqual(browserNbt.simplify(nbtData), nbt.simplify(nbtData));
  }
});

test('demo builds a full room, then runs every data type through the real engine', async () => {
  const { engine, dbId, run } = await openRoom();
  const { snapshot, capacity } = await engine.session();
  assert.equal(capacity.maxDatabases, 64);
  assert.equal(capacity.availableSlots, 63);
  assert.equal(snapshot?.placedBlocks.length, snapshot?.blueprint.blocks.length);

  assert.equal(await run('SET name "Steve"'), 'OK');
  assert.match(await run('GET name'), /Steve/);
  await run('INCR hits');
  assert.match(await run('INCR hits'), /2/);
  await run('RPUSH q a b c');
  assert.match(await run('LRANGE q 0 -1'), /a[\s\S]*b[\s\S]*c/);
  await run('HSET user name Alex');
  assert.match(await run('HGET user name'), /Alex/);
  await run('SADD tags x y');
  assert.match(await run('SCARD tags'), /2/);
  const essay = 'y'.repeat(5000);
  await run(`SET essay ${essay}`);
  assert.ok((await run('GET essay')).includes(essay));
  await run('MSET a 1 b 2 c 3');
  assert.match(await run('DBSIZE'), /9/);
  await run('DEL a');
  assert.match(await run('EXISTS a'), /0/);
  assert.match(await run('INFO'), /in_browser/);

  const { containers } = (await engine.session()).snapshot!;
  const bucket = containers.find((c) => c.role === 'bucket' && c.usedSlots > 0)!;
  assert.equal((await engine.inspect(dbId, bucket.id)).usedSlots, bucket.usedSlots);
  assert.match(await engine.export(dbId, 'json'), /Steve/);
});

test('every opened container is closed again, including no-op writes', async () => {
  const { frames, run } = await openRoom();
  await run('SET k v');
  await run('SET k v2 NX');
  await run('GET k');
  const count = (stage: string) =>
    frames.filter((f) => f.type === 'operation_event' && (f.payload as { stage: string }).stage === stage)
      .length;
  assert.ok(count('container_opened') >= 3);
  assert.equal(count('container_opened'), count('container_closed'));
});

test('commands sent together use different bots and never lose an update', async () => {
  const { engine, dbId, frames, run } = await openRoom(new MemoryStorage(), 40);
  frames.length = 0;
  const replies = await Promise.all(['a', 'b', 'c'].map(() => run('INCR race')));
  assert.deepEqual(replies.map((r) => r.replace(/\D/g, '')).sort(), ['1', '2', '3']);

  frames.length = 0;
  await Promise.all([run('SET motto x'), run('HSET player job builder'), run('SADD biomes desert')]);
  const used = new Set(
    frames
      .filter((f) => f.type === 'operation_event')
      .map((f) => (f.payload as { workerId?: string }).workerId)
      .filter(Boolean)
  );
  assert.equal(used.size, 3);
  await engine.destroy(dbId);
});

test('a page reload restores the same database without replaying the walk', async () => {
  const { storage, dbId, run } = await openRoom();
  await run('SET keep me');
  await run('RPUSH q 1 2 3');

  const reloaded = new DemoEngine({ storage, speed: 1 });
  const started = Date.now();
  const session = await reloaded.session();
  assert.ok(Date.now() - started < 1000);
  assert.equal(session.dbId, dbId);
  assert.equal(session.snapshot?.status, 'ready');
  assert.deepEqual(session.snapshot?.keys.map((k) => k.key).sort(), ['keep', 'q']);
  await reloaded.destroy(dbId);
  assert.equal(storage.value, null);
});

test('mirrors gateway errors and survives unreadable saves', async () => {
  const code = (expected: string) => (err: unknown) => err instanceof DemoEngineError && err.code === expected;

  const slow = new DemoEngine({ storage: new MemoryStorage(), speed: 1 });
  const { dbId } = await slow.provision();
  await assert.rejects(slow.command(dbId, 'PING'), code('NOT_READY'));
  await slow.destroy(dbId);
  await assert.rejects(slow.command(dbId, 'PING'), code('NOT_FOUND'));

  const { run } = await openRoom();
  for (let i = 0; i < 60; i++) await run('PING');
  await assert.rejects(run('PING'), code('RATE_LIMITED'));

  const storage = new MemoryStorage();
  const broken = { v: 1, dbId: 'x', regionIndex: 1, built: true, expiresAt: 9e15, world: { 'list-0': 3 } };
  for (const value of ['not json', '{"v":2}', JSON.stringify(broken)]) {
    storage.value = value;
    assert.equal((await new DemoEngine({ storage }).session()).hasDatabase, false);
  }
});

test('paces like the recorded real server and keeps bots on walkable tiles', async () => {
  const buildStart = Date.now();
  const { engine, dbId, frames, run } = await openRoom(new MemoryStorage(), 1);
  const buildMs = Date.now() - buildStart;
  // The real server took 24.8 s for the same 367 blocks.
  assert.ok(buildMs > 18_000 && buildMs < 32_000, `build took ${buildMs}ms`);

  const { trace } = await engine.command(dbId, 'SET username "Ahmad"');
  const { persistenceMs } = trace.timing;
  assert.ok(persistenceMs > 250 && persistenceMs < 450, JSON.stringify(trace.timing));
  await Promise.all([run('GET username'), run('MSET city Oslo color red visits 41')]);
  console.log(`build ${buildMs}ms, SET ${JSON.stringify(trace.timing)}`);

  const { blueprint } = (await engine.session()).snapshot!;
  const solid = new Set(blueprint.containers.map((c) => `${c.pos.x},${c.pos.z}`));
  const last = new Map<string, WorkerSnapshot>();
  for (const frame of frames) {
    if (frame.type !== 'worker_update') continue;
    const w = frame.payload as WorkerSnapshot;
    const prev = last.get(w.id);
    last.set(w.id, w);
    if (w.pos.y !== blueprint.origin.y + 1) continue;
    const tile = `${Math.floor(w.pos.x)},${Math.floor(w.pos.z)}`;
    assert.ok(!solid.has(tile), `${w.id} walked into a container at ${tile}`);
    if (prev?.status === 'moving' && w.status === 'moving' && prev.pos.y === w.pos.y) {
      const step = Math.hypot(w.pos.x - prev.pos.x, w.pos.z - prev.pos.z);
      assert.ok(step < 0.3, `${w.id} moved ${step} blocks in one tick`);
    }
  }
  await engine.destroy(dbId);
});
