#!/usr/bin/env node
/**
 * Live End-to-End & Cold Restart Recovery Verification for Redisn't.
 * Assumes PaperMC 1.20.4 is running on MC_HOST:MC_PORT (default 127.0.0.1:25565).
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const ENGINE_URL = process.env.ENGINE_URL || 'http://127.0.0.1:4000';
const RESP_TCP_PORT = Number(process.env.RESP_TCP_PORT || 6379);
const ADMIN_TOKEN = process.env.ADMIN_API_TOKEN || 'e2e-local-admin-token-1234567890';
let sessionCookie = '';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function api(route, init = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(sessionCookie ? { Cookie: sessionCookie } : {}),
    ...(init.headers || {})
  };
  const res = await fetch(`${ENGINE_URL}${route}`, { ...init, headers });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    sessionCookie = setCookie.split(';')[0];
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${route}: ${text}`);
  }
  return json;
}

async function runCmd(dbId, command) {
  const out = await api(`/api/databases/${encodeURIComponent(dbId)}/command`, {
    method: 'POST',
    body: JSON.stringify({ command })
  });
  console.log(`  > ${command}  =>  ${out.formatted.replace(/\n/g, ' | ')} (${out.trace.timing.totalMs}ms, workers=[${out.trace.workersUsed.join(',')}])`);
  return out;
}

async function waitForEngineReady(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${ENGINE_URL}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error('Timed out waiting for engine /api/health');
}

function spawnEngine(label) {
  console.log(`\n[e2e] Starting engine process (${label})...`);
  const child = spawn(process.execPath, ['apps/engine/dist/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ENGINE_HOST: '127.0.0.1',
      ENGINE_PORT: '4000',
      RESP_TCP_ENABLED: 'true',
      RESP_TCP_PORT: String(RESP_TCP_PORT),
      ADMIN_API_TOKEN: ADMIN_TOKEN,
      RATE_LIMIT_COMMAND_MAX: '500'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => process.stdout.write(`[engine:${label}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[engine:${label}:err] ${d}`));
  return child;
}

async function killEngine(child, label) {
  if (!child || child.killed) return;
  console.log(`\n[e2e] Stopping engine process (${label})...`);
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((r) => child.once('exit', r)),
    sleep(4000).then(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    })
  ]);
  await sleep(1500);
}

async function testRawTcpResp() {
  console.log('\n[e2e] Verifying raw TCP RESP2 listener on 127.0.0.1:' + RESP_TCP_PORT);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: RESP_TCP_PORT });
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('TCP RESP2 test timed out'));
    }, 15000);

    socket.on('connect', () => {
      socket.write('*2\r\n$4\r\nPING\r\n$3\r\nTCP\r\n');
      socket.write('*3\r\n$3\r\nSET\r\n$7\r\ntcp_key\r\n$8\r\ntcp_pass\r\n');
    });

    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('$3\r\nTCP\r\n') && data.includes('+OK\r\n')) {
        clearTimeout(timer);
        socket.end();
        console.log('  TCP RESP2 verified: PING -> $3\\r\\nTCP\\r\\n, SET tcp_key -> +OK\\r\\n');
        resolve();
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  let engine1 = null;
  let engine2 = null;

  try {
    // 1. Start engine #1
    engine1 = spawnEngine('run-1');
    await waitForEngineReady();

    // 2. Provision isolated Minecraft warehouse (3 workers build live)
    console.log('\n[e2e] Provisioning new Minecraft warehouse with 3 Mineflayer workers...');
    const created = await api('/api/databases', { method: 'POST' });
    const dbId = created.dbId;
    assert.ok(dbId, 'dbId returned');
    assert.equal(created.snapshot.status, 'ready');
    assert.equal(created.snapshot.buildProgress.placed, created.snapshot.buildProgress.total);
    console.log(`[e2e] Built ${created.snapshot.buildProgress.placed} blocks in region #${created.snapshot.regionIndex} (${dbId})`);

    // 3. Server & Basic Commands
    console.log('\n[e2e] Testing Server & String commands...');
    assert.equal((await runCmd(dbId, 'PING')).formatted, 'PONG');
    assert.equal((await runCmd(dbId, 'PING "hello"')).formatted, '"hello"');
    assert.equal((await runCmd(dbId, 'ECHO "minecraft-redis"')).formatted, '"minecraft-redis"');
    assert.ok((await runCmd(dbId, 'INFO')).formatted.includes('storage_backend:minecraft_papermc_1.20.4_zero_plugins'));

    assert.equal((await runCmd(dbId, 'SET username "Ahmad"')).formatted, 'OK');
    assert.equal((await runCmd(dbId, 'GET username')).formatted, '"Ahmad"');

    // NX / XX semantics
    assert.equal((await runCmd(dbId, 'SET nx_key "first" NX')).formatted, 'OK');
    assert.equal((await runCmd(dbId, 'SET nx_key "second" NX')).formatted, '(nil)');
    assert.equal((await runCmd(dbId, 'SET nx_key "updated" XX')).formatted, 'OK');
    assert.equal((await runCmd(dbId, 'GET nx_key')).formatted, '"updated"');

    // TTL / EX / EXPIRE
    assert.equal((await runCmd(dbId, 'SET temp_key "ttl_val" EX 120')).formatted, 'OK');
    const ttlRes = await runCmd(dbId, 'TTL temp_key');
    assert.ok(ttlRes.resp.kind === 'integer' && ttlRes.resp.value > 0 && ttlRes.resp.value <= 120);
    const pttlRes = await runCmd(dbId, 'PTTL temp_key');
    assert.ok(pttlRes.resp.kind === 'integer' && pttlRes.resp.value > 0);
    assert.equal((await runCmd(dbId, 'EXPIRE temp_key 300')).formatted, '(integer) 1');

    // Parallel MSET across multiple Mineflayer workers!
    console.log('\n[e2e] Testing parallel MSET across 3 workers & MGET...');
    const msetRes = await runCmd(
      dbId,
      'MSET p:1 Alpha p:2 Beta p:3 Gamma p:4 Delta p:5 Epsilon p:6 Zeta'
    );
    assert.equal(msetRes.formatted, 'OK');
    assert.ok(
      msetRes.trace.workersUsed.length >= 2,
      `Expected parallel workers on MSET, got ${msetRes.trace.workersUsed.join(',')}`
    );
    const mgetRes = await runCmd(dbId, 'MGET p:1 p:2 p:3 p:4 p:5 p:6 missing_key');
    assert.deepEqual(
      mgetRes.resp.value.map((v) => v.value),
      ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', null]
    );

    // INCR / DECR (Gold Nugget stack visual!)
    console.log('\n[e2e] Testing INCR / DECR (Gold Nuggets)...');
    assert.equal((await runCmd(dbId, 'INCR visits')).formatted, '(integer) 1');
    assert.equal((await runCmd(dbId, 'INCR visits')).formatted, '(integer) 2');
    assert.equal((await runCmd(dbId, 'INCR visits')).formatted, '(integer) 3');
    assert.equal((await runCmd(dbId, 'DECR visits')).formatted, '(integer) 2');

    // Large Value Book & Quill Overflow (> 3072 bytes)
    console.log('\n[e2e] Testing Large String Book & Quill Overflow (>3KB)...');
    const bigPayload = 'REDISNT-MINECRAFT-OVERFLOW-BOOK-DATA-'.repeat(130); // ~4810 bytes
    assert.equal((await runCmd(dbId, `SET big_doc "${bigPayload}"`)).formatted, 'OK');
    const bigGet = await runCmd(dbId, 'GET big_doc');
    assert.equal(bigGet.resp.value, bigPayload);
    const overflowSnap = await api(`/api/databases/${encodeURIComponent(dbId)}/containers/overflow-0`);
    assert.ok(
      overflowSnap.slots.some((s) => s.itemName === 'writable_book' && s.redisKey === 'big_doc'),
      'Expected writable_book in overflow-0 chest'
    );

    // Lists (Emeralds in list-0/1)
    console.log('\n[e2e] Testing Lists (Emeralds)...');
    assert.equal((await runCmd(dbId, 'LPUSH queue a b c')).formatted, '(integer) 3');
    assert.equal((await runCmd(dbId, 'RPUSH queue z')).formatted, '(integer) 4');
    const lrange1 = await runCmd(dbId, 'LRANGE queue 0 -1');
    assert.deepEqual(lrange1.resp.value.map((x) => x.value), ['c', 'b', 'a', 'z']);
    assert.equal((await runCmd(dbId, 'LLEN queue')).formatted, '(integer) 4');
    assert.equal((await runCmd(dbId, 'LPOP queue')).formatted, '"c"');
    assert.equal((await runCmd(dbId, 'RPOP queue')).formatted, '"z"');
    const lrange2 = await runCmd(dbId, 'LRANGE queue 0 -1');
    assert.deepEqual(lrange2.resp.value.map((x) => x.value), ['b', 'a']);

    // Hashes (Name Tags in Barrels!)
    console.log('\n[e2e] Testing Hashes (Name Tags in Barrels)...');
    assert.equal((await runCmd(dbId, 'HSET user:ahmad role "Engineer" lang "TypeScript"')).formatted, '(integer) 2');
    assert.equal((await runCmd(dbId, 'HGET user:ahmad role')).formatted, '"Engineer"');
    const hkeys = await runCmd(dbId, 'HKEYS user:ahmad');
    assert.deepEqual(hkeys.resp.value.map((x) => x.value), ['lang', 'role']);
    const hgetall = await runCmd(dbId, 'HGETALL user:ahmad');
    assert.deepEqual(hgetall.resp.value.map((x) => x.value), ['lang', 'TypeScript', 'role', 'Engineer']);
    assert.equal((await runCmd(dbId, 'HDEL user:ahmad lang')).formatted, '(integer) 1');
    assert.equal((await runCmd(dbId, 'HGET user:ahmad lang')).formatted, '(nil)');

    // Sets (Amethyst Shards)
    console.log('\n[e2e] Testing Sets (Amethyst Shards)...');
    assert.equal((await runCmd(dbId, 'SADD tags redis minecraft mineflayer redis')).formatted, '(integer) 3');
    assert.equal((await runCmd(dbId, 'SCARD tags')).formatted, '(integer) 3');
    assert.equal((await runCmd(dbId, 'SISMEMBER tags minecraft')).formatted, '(integer) 1');
    assert.equal((await runCmd(dbId, 'SISMEMBER tags postgres')).formatted, '(integer) 0');
    const smembers = await runCmd(dbId, 'SMEMBERS tags');
    assert.deepEqual(smembers.resp.value.map((x) => x.value), ['minecraft', 'mineflayer', 'redis']);
    assert.equal((await runCmd(dbId, 'SREM tags mineflayer')).formatted, '(integer) 1');

    // Transactions (MULTI / EXEC / DISCARD)
    console.log('\n[e2e] Testing Transactions (MULTI / EXEC / DISCARD)...');
    assert.equal((await runCmd(dbId, 'MULTI')).formatted, 'OK');
    assert.equal((await runCmd(dbId, 'SET tx:a "committed"')).formatted, 'QUEUED');
    assert.equal((await runCmd(dbId, 'INCR tx:num')).formatted, 'QUEUED');
    const execRes = await runCmd(dbId, 'EXEC');
    assert.equal(execRes.resp.kind, 'array');
    assert.equal(execRes.resp.value.length, 2);

    assert.equal((await runCmd(dbId, 'MULTI')).formatted, 'OK');
    assert.equal((await runCmd(dbId, 'SET tx:aborted "nope"')).formatted, 'QUEUED');
    assert.equal((await runCmd(dbId, 'DISCARD')).formatted, 'OK');
    assert.equal((await runCmd(dbId, 'GET tx:aborted')).formatted, '(nil)');

    // Keys / Types / Exists / Del / DBSize
    assert.equal((await runCmd(dbId, 'TYPE user:ahmad')).formatted, 'hash');
    assert.equal((await runCmd(dbId, 'TYPE queue')).formatted, 'list');
    assert.equal((await runCmd(dbId, 'TYPE tags')).formatted, 'set');
    assert.equal((await runCmd(dbId, 'EXISTS username user:ahmad nope')).formatted, '(integer) 2');
    assert.equal((await runCmd(dbId, 'DEL nx_key')).formatted, '(integer) 1');
    assert.equal((await runCmd(dbId, 'GET nx_key')).formatted, '(nil)');
    const keysRes = await runCmd(dbId, 'KEYS *');
    assert.ok(keysRes.resp.value.length >= 13);
    const dbSizeBefore = (await runCmd(dbId, 'DBSIZE')).resp.value;
    assert.ok(dbSizeBefore >= 13);

    // Raw TCP RESP2 test (redis-cli compatibility)
    await testRawTcpResp();

    // Export JSON & RESP test (authenticated via signed session cookie)
    const jsonExpRes = await fetch(`${ENGINE_URL}/api/databases/${encodeURIComponent(dbId)}/export?format=json`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(jsonExpRes.status, 200);
    const jsonExp = await jsonExpRes.json();
    assert.equal(jsonExp.records.username.value, 'Ahmad');

    const respExpRes = await fetch(`${ENGINE_URL}/api/databases/${encodeURIComponent(dbId)}/export?format=resp`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(respExpRes.status, 200);
    const respExpText = await respExpRes.text();
    assert.ok(respExpText.includes('username'));

    // Security check: unauthenticated export is rejected (401) and /api/health does not expose dbIds
    const unauthExp = await fetch(`${ENGINE_URL}/api/databases/${encodeURIComponent(dbId)}/export?format=json`);
    assert.equal(unauthExp.status, 401);
    const healthJson = await (await fetch(`${ENGINE_URL}/api/health`)).json();
    assert.equal('databases' in healthJson, false);

    // =========================================================================
    // 4. KILL ENGINE #1 COMPLETELY AND PROVE 100% COLD RECONSTRUCTION FROM MC!
    // =========================================================================
    await killEngine(engine1, 'run-1');
    engine1 = null;

    engine2 = spawnEngine('run-2-cold-restart');
    await waitForEngineReady();

    console.log('\n[e2e] Cold-reconstructing Region #0 directly from Minecraft chests & barrels...');
    const rec = await api('/api/databases/recover', {
      method: 'POST',
      headers: { 'x-redisnt-admin-token': ADMIN_TOKEN },
      body: JSON.stringify({ regionIndex: 0 })
    });
    const recDbId = rec.dbId;
    console.log(`[e2e] Recovered dbId=${recDbId} with ${rec.recoveredKeys} keys straight from Minecraft!`);

    // Verify EVERY single key & data structure survived full Node.js process restart!
    assert.equal((await runCmd(recDbId, 'GET username')).formatted, '"Ahmad"');
    assert.equal((await runCmd(recDbId, 'GET visits')).formatted, '"2"');
    assert.equal((await runCmd(recDbId, 'GET tcp_key')).formatted, '"tcp_pass"');
    assert.equal((await runCmd(recDbId, 'GET tx:a')).formatted, '"committed"');
    assert.equal((await runCmd(recDbId, 'GET tx:num')).formatted, '"1"');
    assert.equal((await runCmd(recDbId, 'GET big_doc')).resp.value, bigPayload);
    assert.deepEqual(
      (await runCmd(recDbId, 'LRANGE queue 0 -1')).resp.value.map((x) => x.value),
      ['b', 'a']
    );
    assert.equal((await runCmd(recDbId, 'HGET user:ahmad role')).formatted, '"Engineer"');
    assert.deepEqual(
      (await runCmd(recDbId, 'SMEMBERS tags')).resp.value.map((x) => x.value),
      ['minecraft', 'redis']
    );
    assert.equal((await runCmd(recDbId, 'GET p:6')).formatted, '"Zeta"');
    const ttlAfter = (await runCmd(recDbId, 'TTL temp_key')).resp.value;
    assert.ok(ttlAfter > 0, `Expected preserved TTL on temp_key after restart, got ${ttlAfter}`);

    console.log('\n================================================================');
    console.log('  ALL LIVE E2E & COLD RESTART RECOVERY ASSERTIONS PASSED! (100%)');
    console.log('================================================================\n');
  } finally {
    await killEngine(engine1, 'run-1');
    await killEngine(engine2, 'run-2-cold-restart');
  }
}

main().catch((err) => {
  console.error('\n[e2e] FAILED:', err);
  process.exit(1);
});
