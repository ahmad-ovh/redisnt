import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRoomBlueprint } from '@redisnt/shared';
import { SimulatedWorkerPool } from '../simulation/simulatedWorkerPool.js';
import { RedisDatabase } from './databaseInstance.js';

/** Any visitor of a public instance can send these. Each would once have frozen or killed the engine for everyone. */
const ABUSE: Array<[argv: string[], answer: RegExp]> = [
  [['EVAL', 'while true do end', '0'], /ran longer/],
  [['EVAL', "return (('a'):rep(40)):find(('a*'):rep(30) .. 'b')", '0'], /ran longer/],
  [['EVAL', 'local t = {} for i = 1, 60 do t = {t, t} end return cjson.encode(t)', '0'], /ran longer|too much memory/],
  [['EVAL', 'local t = {} for i = 1, 60 do t = {t, t} end return t', '0'], /ran longer|too much memory/],
  [['EVAL', "local t = {} while true do t[#t + 1] = ('x'):rep(1000) end", '0'], /ran longer|too much memory/],
  [['EVAL', "local t = {} for i = 1, 4000 do t[i] = redis.call('GET', KEYS[1]) end return t", '1', 'big'], /reply is too big/],
  [['MGET', ...Array<string>(4000).fill('big')], /reply is too big/],
  [['SRANDMEMBER', 'set', '-1000000000'], /out of range/],
  [['HRANDFIELD', 'hash', '-1000000000'], /out of range/],
  [['ZRANDMEMBER', 'zset', '-1000000000'], /out of range/],
  [['SETRANGE', 'new', '536870000', 'x'], /too big/],
  [['KEYS', `${'*a'.repeat(28)}*b`], /^$/]
];

test('no single command can freeze or crash the engine', async () => {
  const now = Date.now();
  const db = new RedisDatabase({
    dbId: 'abuse-test',
    regionIndex: 0,
    blueprint: buildRoomBlueprint(0),
    createdAt: now,
    expiresAt: now + 86_400_000,
    driver: new SimulatedWorkerPool({ speed: Infinity })
  });
  await db.provision();
  const run = async (...argv: string[]) => (await db.executeArgv(argv)).resp;
  await run('SET', 'big', 'a'.repeat(250_000));
  await run('SET', 'a'.repeat(60), '1');
  await run('SADD', 'set', 'a', 'b');
  await run('HSET', 'hash', 'f', 'v');
  await run('ZADD', 'zset', '1', 'a');

  for (const [argv, answer] of ABUSE) {
    const name = argv.join(' ').slice(0, 80);
    const started = Date.now();
    const reply = await run(...argv);
    assert.ok(Date.now() - started < 3000, `${name} took ${Date.now() - started} ms`);
    assert.match(reply.kind === 'error' ? reply.value : '', answer, name);
  }
  assert.deepEqual(await run('GET', 'zz'), { kind: 'bulk', value: null });
});
