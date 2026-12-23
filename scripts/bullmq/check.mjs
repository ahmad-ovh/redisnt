/**
 * Runs BullMQ, unmodified, against the engine and checks what a job queue must get right.
 *
 *   cd scripts/bullmq && npm install && node check.mjs [host:port] [jobs] [words in a check's name]
 *
 * Works against real Redis too, which is how the expectations were checked. FLUSHES THE SERVER.
 */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { FlowProducer, Queue, QueueEvents, Worker } from 'bullmq';
import Redis from 'ioredis';

const [host, port] = (process.argv[2] ?? '127.0.0.1:6399').split(':');
const JOBS = Number(process.argv[3] ?? 40);
const ONLY = process.argv[4] ?? '';
const PATIENCE_MS = Number(process.env.PATIENCE_MS ?? 20_000);
const connection = { host, port: Number(port), maxRetriesPerRequest: null };

const open = [];
const track = (resource) => {
  resource.on('error', (error) => console.error('  client error:', error.message));
  open.push(resource);
  return resource;
};
const queue = (name) => track(new Queue(name, { connection }));
/** Slow storage needs patient locks, or BullMQ takes a job for stalled and hands it out again. */
const LOCK_MS = Number(process.env.LOCK_MS ?? 30_000);
const worker = (name, handler, options = {}) =>
  track(new Worker(name, handler, { connection, lockDuration: LOCK_MS, stalledInterval: LOCK_MS, ...options }));

async function until(what, condition) {
  const deadline = Date.now() + PATIENCE_MS;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`gave up waiting until ${what}`);
    await sleep(25);
  }
}

const checks = {
  async 'every job runs exactly once, on several workers'() {
    const jobs = queue('once');
    const runs = new Map();
    for (let i = 0; i < 3; i++) {
      worker('once', async (job) => {
        runs.set(job.data.n, (runs.get(job.data.n) ?? 0) + 1);
        return job.data.n * 2;
      }, { concurrency: 4 });
    }
    await jobs.addBulk(Array.from({ length: JOBS }, (_, n) => ({ name: 'double', data: { n } })));
    await until('all jobs are completed', async () => (await jobs.getCompletedCount()) === JOBS);
    assert.equal(runs.size, JOBS);
    assert.ok([...runs.values()].every((count) => count === 1), 'a job ran twice');
    const done = await jobs.getCompleted(0, JOBS);
    assert.ok(done.every((job) => job.returnvalue === job.data.n * 2), 'a result was lost');
  },

  async 'a waiting worker picks up a new job'() {
    const jobs = queue('wake');
    let ran = 0;
    const idle = worker('wake', async () => ++ran);
    await idle.waitUntilReady();
    await sleep(300);
    const added = Date.now();
    await jobs.add('late', {});
    await until('the job ran', () => ran === 1);
    return `after ${Date.now() - added} ms`;
  },

  async 'a failing job is retried, then succeeds'() {
    const jobs = queue('retry');
    const attempts = [];
    worker('retry', async (job) => {
      attempts.push(job.attemptsMade);
      if (attempts.length < 3) throw new Error('not yet');
      return 'finally';
    });
    const job = await jobs.add('stubborn', {}, { attempts: 3, backoff: { type: 'fixed', delay: 50 } });
    await until('the job completed', async () => (await job.getState()) === 'completed');
    assert.deepEqual(attempts, [0, 1, 2]);
  },

  async 'a job that keeps failing ends up in failed, with its reason'() {
    const jobs = queue('fail');
    worker('fail', async () => {
      throw new Error('broken pickaxe');
    });
    const { id } = await jobs.add('doomed', {}, { attempts: 2 });
    await until('the job failed', async () => (await jobs.getFailedCount()) === 1);
    const job = await jobs.getJob(id);
    assert.equal(job.failedReason, 'broken pickaxe');
    assert.equal(job.attemptsMade, 2);
  },

  async 'a delayed job waits for its time'() {
    const jobs = queue('delay');
    let ranAt = 0;
    worker('delay', async () => void (ranAt = Date.now()));
    const added = Date.now();
    await jobs.add('later', {}, { delay: 600 });
    await until('the job ran', () => ranAt > 0);
    assert.ok(ranAt - added >= 590, `ran after ${ranAt - added} ms`);
    return `asked for 600 ms, ran after ${ranAt - added}`;
  },

  async 'priorities decide the order'() {
    const jobs = queue('priority');
    for (const priority of [3, 1, 2]) await jobs.add('job', { priority }, { priority });
    const order = [];
    worker('priority', async (job) => void order.push(job.data.priority));
    await until('all ran', () => order.length === 3);
    assert.deepEqual(order, [1, 2, 3]);
  },

  async 'a parent waits for its children'() {
    const flow = track(new FlowProducer({ connection }));
    const order = [];
    worker('children', async (job) => {
      order.push(job.name);
      return job.name.toUpperCase();
    });
    worker('parents', async (job) => {
      order.push(job.name);
      return Object.values(await job.getChildrenValues()).sort();
    });
    const { job } = await flow.add({
      name: 'craft',
      queueName: 'parents',
      children: ['wood', 'stone'].map((name) => ({ name, queueName: 'children' }))
    });
    const parents = queue('parents');
    await until('the parent completed', async () => (await parents.getCompletedCount()) === 1);
    assert.equal(order.at(-1), 'craft');
    assert.deepEqual((await parents.getJob(job.id)).returnvalue, ['STONE', 'WOOD']);
  },

  async 'events and progress arrive in order'() {
    const events = track(new QueueEvents('events', { connection }));
    await events.waitUntilReady();
    const seen = [];
    for (const name of ['added', 'active', 'progress', 'completed']) events.on(name, () => seen.push(name));
    worker('events', async (job) => void (await job.updateProgress(50)));
    await queue('events').add('tracked', {});
    await until('completed was seen', () => seen.includes('completed'));
    assert.deepEqual(seen, ['added', 'active', 'progress', 'completed']);
  },

  async 'a rate limit is kept'() {
    const jobs = queue('limit');
    const times = [];
    worker('limit', async () => void times.push(Date.now()), { limiter: { max: 1, duration: 300 }, concurrency: 5 });
    await jobs.addBulk([1, 2, 3].map((n) => ({ name: 'slow', data: { n } })));
    await until('all ran', () => times.length === 3);
    assert.ok(times[2] - times[0] >= 550, `three jobs in ${times[2] - times[0]} ms`);
  },

  async 'pause stops the queue and resume continues it'() {
    const jobs = queue('pause');
    let ran = 0;
    worker('pause', async () => ++ran);
    await jobs.pause();
    await jobs.add('held', {});
    await sleep(300);
    assert.equal(ran, 0);
    await jobs.resume();
    await until('the job ran', () => ran === 1);
  },

  async 'a repeating job keeps coming'() {
    const jobs = queue('repeat');
    let ran = 0;
    worker('repeat', async () => ++ran);
    await jobs.upsertJobScheduler('clock', { every: 200 }, { name: 'tick' });
    await until('it ran 3 times', () => ran >= 3);
    await jobs.removeJobScheduler('clock');
  }
};

const admin = new Redis(connection);
await admin.flushall();
let failed = 0;
const chosen = Object.entries(checks).filter(([name]) => name.includes(ONLY));
for (const [name, check] of chosen) {
  const started = Date.now();
  try {
    const note = await check();
    console.log(`ok    ${name} (${Date.now() - started} ms${note ? `, ${note}` : ''})`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
  await Promise.race([Promise.all(open.splice(0).map((resource) => resource.close().catch(() => {}))), sleep(5000)]);
}
console.log(`${chosen.length - failed} of ${chosen.length} checks passed`);
await admin.quit();
process.exit(failed === 0 ? 0 : 1);
