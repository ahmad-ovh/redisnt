#!/usr/bin/env node
/**
 * Runs the test suite that ships with Redis 7.0.15 against the engine, in the suite's own
 * "external server" mode, and relates the outcome to what real Redis scores in that same mode.
 *
 *   node scripts/conformance/redis-suite.mjs [options]
 *
 * The suite is downloaded once into `.cache/` and used unmodified. Every test that real Redis
 * passes and the engine does not is reported, including tests that were never reached.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const VERSION = '7.0.15';
const SOURCE_URL = `https://download.redis.io/releases/redis-${VERSION}.tar.gz`;
const SOURCE_SHA256 = '98066f5363504b26c34dd20fbcc3c957990d764cdf42576c836fc021073f4341';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = path.join(ROOT, '.cache');
const SUITE = path.join(CACHE, `redis-${VERSION}`);

const UNITS = [
  'type/string',
  'type/incr',
  'type/list',
  'type/list-2',
  'type/list-3',
  'type/hash',
  'type/set',
  'type/zset',
  'type/stream',
  'type/stream-cgroups',
  'expire',
  'scan',
  'sort',
  'multi',
  'scripting',
  'functions',
  'pubsub',
  'bitops',
  'bitfield',
  'hyperloglog',
  'geo',
  'keyspace',
  'dump',
  'protocol',
  'tracking',
  'info-command',
  'introspection',
  'introspection-2',
  'slowlog',
  'other',
  'quit'
];

/**
 * What the Redis project itself excludes when it tests against an external server without DEBUG
 * (its "external nodebug" CI job), plus replication, which the engine does not offer.
 */
const DEFAULT_TAGS = '-slow -needs:debug -needs:repl';

/** Tests that cannot be meaningful against a server the suite did not start itself. */
const UNSUITABLE = {
  'CONFIG SET rollback on apply error': 'moves the server to another port unless it shares a network namespace with the suite'
};

const USAGE = `Usage: node scripts/conformance/redis-suite.mjs [options]

  --engine host:port    server under test          (default 127.0.0.1:6399)
  --redis host:port     real Redis ${VERSION}         (default 127.0.0.1:6390)
  --units a,b           e.g. type/string,expire    (default: all, see --list)
  --tags "..."          suite tag filter           (default "${DEFAULT_TAGS}")
  --baseline            only (re)record what real Redis passes
  --stall seconds       give up on a silent test   (default 60)
  --max-reruns n        reruns per unit to get past tests that hang or wreck the connection (default 10)
  --json file           write every test result
  --list                print the units and exit

BOTH SERVERS ARE FLUSHED. The baseline is kept in .cache/ and recorded on first use.
Environment: TCLSH and TCLSH_REDIS override the interpreter for the engine and for real Redis.
Exit status: 0 the engine passes all that real Redis passes, 1 it does not, 2 could not run.`;

/** @typedef {{ name: string, status: 'passed' | 'failed' | 'crashed' | 'hung', message?: string }} TestResult */
/**
 * @typedef {object} UnitResult
 * @property {string} unit
 * @property {boolean} completed  Whether the suite reached the end of the file.
 * @property {number} runs        1, plus reruns that skipped a test which had stopped an earlier run.
 * @property {TestResult[]} tests
 * @property {number} ignored     Tests or blocks excluded by tag, which are counted nowhere else.
 * @property {string[]} aborts    Errors outside any test. Each one ends a block and hides its later tests.
 * @property {number} seconds
 */

// ---------------------------------------------------------------------------------------------
// Preparation

async function ensureSuite() {
  if (existsSync(path.join(SUITE, 'tests/test_helper.tcl'))) return;
  console.log(`Downloading ${SOURCE_URL}`);
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(archive).digest('hex');
  if (digest !== SOURCE_SHA256) throw new Error(`Checksum mismatch for ${SOURCE_URL}: ${digest}`);

  await mkdir(SUITE, { recursive: true });
  // The archive goes through stdin because GNU tar reads "C:\..." as a remote host.
  const tar = spawnSync('tar', ['-xzf', '-', '--strip-components=1'], { cwd: SUITE, input: archive });
  if (tar.status !== 0) throw new Error(`Could not unpack Redis: ${tar.stderr ?? tar.error}`);
}

const works = ([command, ...args]) => spawnSync(command, args, { input: 'puts ok' }).stdout?.toString().trim() === 'ok';

/**
 * Finds a Tcl interpreter. On Windows real Redis lives in WSL, and its interpreter should too:
 * the two clocks drift apart, which breaks tests that compare absolute expiry times.
 */
function findTclsh(target) {
  const override = target === 'redis' ? process.env.TCLSH_REDIS : process.env.TCLSH;
  const native = [['tclsh'], ['tclsh8.6'], ['C:\\Program Files\\Git\\mingw64\\bin\\tclsh.exe']];
  const inWsl = [['wsl', '-d', 'Ubuntu-24.04', '--', 'tclsh']];
  const candidates = override ? [override.split(' ')] : target === 'redis' && process.platform === 'win32' ? [...inWsl, ...native] : native;
  const found = candidates.find(works);
  if (!found) throw new Error(`No working tclsh for ${target}, tried: ${candidates.map((c) => c.join(' ')).join('; ')}`);
  return found;
}

// ---------------------------------------------------------------------------------------------
// Server configuration
//
// The suite assumes a fresh server per file and leaves altered settings behind (a hash limit of 2
// entries, a 10 GB payload limit). On a shared server that would decide the results of later units.

/** Sends commands and resolves with the raw reply text once the server closes the connection. */
function talk(endpoint, commands) {
  const [host, port] = endpoint.split(':');
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), host);
    const chunks = [];
    const encode = (argv) => `*${argv.length}\r\n${argv.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', () => reject(new Error(`Lost the server on ${endpoint}`)));
    socket.on('close', () => resolve(Buffer.concat(chunks).toString()));
    // An engine without QUIT would keep the connection open.
    socket.setTimeout(1_000, () => socket.destroy());
    socket.write([...commands, ['QUIT']].map(encode).join(''));
  });
}

/** @returns {Promise<Map<string, string>>} Empty when the server does not support CONFIG GET. */
async function readConfig(endpoint) {
  const reply = await talk(endpoint, [['CONFIG', 'GET', '*']]);
  const strings = [...reply.matchAll(/\$\d+\r\n([^\r]*)\r\n/g)].map((match) => match[1]);
  return new Map(strings.flatMap((name, i) => (i % 2 === 0 ? [[name, strings[i + 1] ?? '']] : [])));
}

async function restoreConfig(endpoint, original) {
  const current = await readConfig(endpoint);
  const changed = [...original].filter(([name, value]) => current.get(name) !== value);
  if (changed.length > 0) await talk(endpoint, changed.map(([name, value]) => ['CONFIG', 'SET', name, value]));
}

// ---------------------------------------------------------------------------------------------
// One run of one unit

/** Splits the suite's console output into its `[status]: message` records. */
class SuiteOutput {
  /** @type {Array<{ status: string, text: string }>} */
  records = [];
  /** @type {string | undefined} The test that was running when the suite noticed a stall. */
  stalledIn;
  finished = false;

  push(rawLine) {
    // The closing summary repeats every failure.
    if (this.finished) return;
    const line = rawLine.replace(/\x1b\[[\d;]*m/g, '');
    const record = /^\[([a-z]+|TIMEOUT|\d+\/\d+ done)\]: (.*)$/.exec(line);
    const stall = /^sock\S* => \(IN PROGRESS\) (.*)$/.exec(line);
    if (stall) this.stalledIn = stall[1];
    else if (record) this.records.push({ status: record[1].replace(/^\d+\/\d+ /, ''), text: record[2] });
    else if (this.records.length > 0) this.records.at(-1).text += `\n${line}`;
    this.finished = record?.[1].endsWith('done') ?? false;
  }

  find(status) {
    return this.records.filter((record) => record.status === status).map((record) => record.text.trim());
  }
}

/** Interprets the records of a run. */
function interpret(output) {
  /** @type {TestResult[]} */
  const tests = [];
  const aborts = output.find('exception');
  for (const { status, text } of output.records) {
    if (status === 'ok') {
      tests.push({ name: text.trim().replace(/ \(\d+ ms\)$/, ''), status: 'passed' });
    } else if (status === 'err') {
      const [headline, ...details] = text.trim().split('\n');
      const message = details.join('\n').slice(0, 2_000);
      const name = /^(.*) in tests\/\S+\.tcl$/.exec(headline)?.[1];
      // A Tcl stack trace means the test raised an error instead of failing an assertion.
      if (name) tests.push({ name, status: /^\s+(while executing|invoked from within)$/m.test(message) ? 'crashed' : 'failed', message });
      else aborts.push(`${headline}\n${message}`.trim());
    }
  }
  if (output.stalledIn) tests.push({ name: output.stalledIn, status: 'hung', message: 'No progress before the timeout.' });
  return { tests, aborts, ignored: output.find('ignore').length };
}

/** @param {{ endpoint: string, tclsh: string[], tags: string, stall: number }} target */
async function runOnce(target, unit, skipped) {
  const [host, port] = target.endpoint.split(':');
  // Relative, because the interpreter may run in WSL and see the disk under another path.
  const skipFile = `tests/tmp/skip-${port}.txt`;
  await mkdir(path.join(SUITE, 'tests/tmp'), { recursive: true });
  await writeFile(path.join(SUITE, skipFile), skipped.join('\n'));

  const [command, ...prefix] = target.tclsh;
  const child = spawn(
    command,
    [
      ...prefix,
      'tests/test_helper.tcl',
      ...['--host', host, '--port', port, '--singledb', '--clients', '1'],
      ...['--single', `unit/${unit}`, '--tags', target.tags, '--skipfile', skipFile, '--timeout', String(target.stall)],
      // Reserves separate control ports for runs against different servers.
      ...['--baseport', String(20_000 + (Number(port) % 1_000) * 40)],
      '--durable'
    ],
    { cwd: SUITE, stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const output = new SuiteOutput();
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => output.push(line));
  child.once('exit', () => {
    if (!output.finished) killWorker(output.find('ready')[0]);
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    lines.once('close', resolve);
  });
  return { ...interpret(output), completed: output.finished };
}

/** The suite cannot kill its worker process on Windows; a stuck one would keep its connections open. */
function killWorker(pid) {
  if (process.platform !== 'win32' || !/^\d+$/.test(pid ?? '')) return;
  spawnSync('taskkill', ['/F', '/FI', `PID eq ${pid}`, '/FI', 'IMAGENAME eq tclsh*']);
}

// ---------------------------------------------------------------------------------------------
// One unit, with reruns

/** Failures that say the connection was left inside a transaction or subscription. */
const LEFTOVER_STATE = /QUEUED|MULTI calls can not be nested|inside MULTI|are allowed in this context/;

/**
 * The test that keeps the ones after it from being judged fairly: one that hung, or one that died
 * and left the shared connection in a state the next test trips over.
 */
function findCulprit(tests) {
  const hung = tests.find((test) => test.status === 'hung');
  if (hung) return hung;
  const victim = tests.findIndex(
    (test, i) => test.status !== 'passed' && LEFTOVER_STATE.test(test.message ?? '') && tests[i - 1]?.status === 'crashed' && !LEFTOVER_STATE.test(tests[i - 1].message)
  );
  return tests[victim - 1];
}

/** Runs a unit, repeating it without the tests that ruin it. Those keep their failure on record. */
async function runUnit(target, unit, maxReruns) {
  const startedAt = Date.now();
  /** @type {Map<string, TestResult>} */
  const culprits = new Map();
  const config = await readConfig(target.endpoint);
  for (let runs = 1; ; runs += 1) {
    const run = await runOnce(target, unit, [...Object.keys(UNSUITABLE), ...culprits.keys()]);
    await restoreConfig(target.endpoint, config);
    const culprit = findCulprit(run.tests);
    if (culprit && runs <= maxReruns && !culprits.has(culprit.name)) {
      culprits.set(culprit.name, culprit);
      continue;
    }
    const tests = [...run.tests, ...culprits.values()];
    return { unit, ...run, tests, runs, seconds: Math.round((Date.now() - startedAt) / 1_000) };
  }
}

// ---------------------------------------------------------------------------------------------
// Comparison and reporting

const countPassed = (tests) => tests.filter((test) => test.status === 'passed').length;

/** Counts names, since loops in the suite reuse them. */
function passesByName(tests) {
  const counts = new Map();
  for (const { name, status } of tests) if (status === 'passed') counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/** Relates an engine result to the tests real Redis passes in the same unit. */
function compare(engine, baseline) {
  const passes = passesByName(engine.tests);
  const seen = new Set(engine.tests.map((test) => test.name));
  const comparison = { expected: 0, passed: 0, failing: [], notReached: [] };
  for (const [name, expected] of passesByName(baseline.tests)) {
    const passed = Math.min(expected, passes.get(name) ?? 0);
    comparison.expected += expected;
    comparison.passed += passed;
    if (passed < expected) (seen.has(name) ? comparison.failing : comparison.notReached).push(name);
  }
  return comparison;
}

const firstLine = (text) => text.split('\n').find((line) => line.trim() !== '')?.slice(0, 160) ?? '';

function printUnit(result, comparison) {
  const failed = result.tests.length - countPassed(result.tests);
  const score = comparison
    ? `${comparison.passed}/${comparison.expected} of what real Redis passes, ${comparison.notReached.length} not reached`
    : `${countPassed(result.tests)} passed, ${failed} failed`;
  const reruns = result.runs > 1 ? `, ${result.runs} runs` : '';
  console.log(`${result.unit.padEnd(20)} ${score} (${result.ignored} excluded by tag${reruns}, ${result.seconds}s)`);
  if (!result.completed) console.log('  the unit did not run to its end');
  for (const abort of result.aborts) console.log(`  block aborted: ${firstLine(abort)}`);
}

async function runAll(target, units, maxReruns, onResult) {
  const results = [];
  for (const unit of units) {
    const result = await runUnit(target, unit, maxReruns);
    results.push(result);
    onResult(result);
  }
  return results;
}

/** Loads the recorded baseline and adds the units it lacks. A different tag filter starts it afresh. */
async function ensureBaseline(target, units, maxReruns, force) {
  const file = path.join(CACHE, 'redis-suite-baseline.json');
  const stored = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : undefined;
  const known = stored?.tags === target.tags ? stored.units : [];
  const wanted = units.filter((unit) => force || !known.some((result) => result.unit === unit));
  if (wanted.length === 0) return known;

  console.log(`Recording the baseline: real Redis on ${target.endpoint}`);
  const fresh = await runAll(target, wanted, maxReruns, (result) => printUnit(result));
  const merged = [...known.filter((result) => !wanted.includes(result.unit)), ...fresh];
  await writeFile(file, `${JSON.stringify({ version: VERSION, tags: target.tags, units: merged }, null, 2)}\n`);
  const tests = fresh.flatMap((result) => result.tests);
  console.log(`Real Redis passes ${countPassed(tests)} of ${tests.length} tests in this mode.\n`);
  return merged;
}

async function main() {
  const { values } = parseArgs({
    options: {
      engine: { type: 'string', default: '127.0.0.1:6399' },
      redis: { type: 'string', default: '127.0.0.1:6390' },
      units: { type: 'string', default: UNITS.join(',') },
      tags: { type: 'string', default: DEFAULT_TAGS },
      baseline: { type: 'boolean', default: false },
      stall: { type: 'string', default: '60' },
      'max-reruns': { type: 'string', default: '10' },
      json: { type: 'string' },
      list: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  });
  if (values.help || values.list) {
    console.log(values.help ? USAGE : UNITS.join('\n'));
    return 0;
  }
  const units = values.units.split(',');
  const unknown = units.filter((unit) => !UNITS.includes(unit));
  if (unknown.length > 0) throw new Error(`Unknown units: ${unknown.join(', ')}. Use --list.`);
  const maxReruns = Number(values['max-reruns']);
  const common = { tags: values.tags, stall: Number(values.stall) };

  await ensureSuite();
  const redis = { ...common, endpoint: values.redis, tclsh: findTclsh('redis') };
  const baseline = await ensureBaseline(redis, units, maxReruns, values.baseline);
  if (values.baseline) return 0;

  console.log(`Testing the engine on ${values.engine}`);
  const engine = { ...common, endpoint: values.engine, tclsh: findTclsh('engine') };
  const report = [];
  await runAll(engine, units, maxReruns, (result) => {
    const comparison = compare(result, baseline.find((candidate) => candidate.unit === result.unit));
    report.push({ ...result, comparison });
    printUnit(result, comparison);
  });

  const expected = report.reduce((sum, { comparison }) => sum + comparison.expected, 0);
  const passed = report.reduce((sum, { comparison }) => sum + comparison.passed, 0);
  console.log(`\nThe engine passes ${passed} of the ${expected} tests that real Redis ${VERSION} itself passes in this mode.`);
  if (values.json) {
    const summary = { version: VERSION, tags: values.tags, unsuitable: UNSUITABLE, expected, passed, units: report };
    await writeFile(values.json, `${JSON.stringify(summary, null, 2)}\n`);
  }
  return passed === expected ? 0 : 1;
}

main().then(
  (status) => {
    process.exitCode = status;
  },
  (error) => {
    console.error(error.message);
    process.exitCode = 2;
  }
);
