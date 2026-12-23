/**
 * Plays identical commands against real Redis and the engine and compares every reply.
 *
 *   npx tsx scripts/conformance/differential.ts [options]
 *
 * See USAGE below for the options, `lib/compare.ts` for what counts as equal, and
 * `lib/scenario.ts` for the notation of the corpora in `cases/`.
 */
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { families as corpora } from './cases/index.js';
import type { Endpoint } from './lib/connection.js';
import { fuzzFamilies, fuzzFamily } from './lib/fuzz.js';
import { measureClockSkew, playScenario, type Mismatch, type Servers } from './lib/play.js';

const USAGE = `Usage: npx tsx scripts/conformance/differential.ts [options]

  --redis host:port     reference server           (default 127.0.0.1:6390)
  --engine host:port    server under test          (default 127.0.0.1:6399)
  --families a,b        only these families        (default all)
  --seed text           fuzzer seed                (default 1)
  --ops n               fuzzed commands per family (default 2000, 0 disables fuzzing)
  --bail                stop at the first mismatch
  --json file           write a machine readable summary
  --list                print the families and exit

BOTH SERVERS ARE FLUSHED. To test families in parallel, give each run its own pair of servers.
Exit status: 0 no mismatch, 1 mismatches, 2 could not run.`;

interface FamilyReport {
  family: string;
  corpus: { scenarios: number; scenariosPassed: number; checks: number; passed: number };
  fuzz: { ops: number; passed: number };
  mismatches: Mismatch[];
  seconds: number;
}

interface Options {
  servers: Servers;
  families: string[];
  seed: string;
  ops: number;
  bail: boolean;
  json: string | undefined;
}

const ALL_FAMILIES = [...new Set([...corpora.map((family) => family.name), ...fuzzFamilies()])];

function parseEndpoint(text: string): Endpoint {
  const [, host, port] = /^(?:(.+):)?(\d+)$/.exec(text) ?? [];
  if (!port) throw new Error(`Expected host:port, got "${text}"`);
  return { host: host ?? '127.0.0.1', port: Number(port) };
}

function readOptions(): Options {
  const { values } = parseArgs({
    options: {
      redis: { type: 'string', default: '127.0.0.1:6390' },
      engine: { type: 'string', default: '127.0.0.1:6399' },
      families: { type: 'string', default: ALL_FAMILIES.join(',') },
      seed: { type: 'string', default: '1' },
      ops: { type: 'string', default: '2000' },
      bail: { type: 'boolean', default: false },
      json: { type: 'string' },
      list: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  });
  if (values.help || values.list) {
    console.log(values.help ? USAGE : ALL_FAMILIES.join('\n'));
    process.exit(0);
  }

  const families = values.families.split(',');
  const unknown = families.filter((name) => !ALL_FAMILIES.includes(name));
  if (unknown.length > 0) throw new Error(`Unknown families: ${unknown.join(', ')}. Use --list.`);
  const ops = Number(values.ops);
  if (!Number.isInteger(ops) || ops < 0) throw new Error(`--ops must be a whole number, got "${values.ops}"`);

  const servers = { redis: parseEndpoint(values.redis), engine: parseEndpoint(values.engine) };
  return { servers, families, seed: values.seed, ops, bail: values.bail, json: values.json };
}

async function testFamily(name: string, { servers, seed, ops, bail }: Options): Promise<FamilyReport> {
  const startedAt = Date.now();
  const report: FamilyReport = {
    family: name,
    corpus: { scenarios: 0, scenariosPassed: 0, checks: 0, passed: 0 },
    fuzz: { ops: 0, passed: 0 },
    mismatches: [],
    seconds: 0
  };
  const shouldStop = (): boolean => bail && report.mismatches.length > 0;

  for (const scenario of corpora.find((family) => family.name === name)?.scenarios ?? []) {
    if (shouldStop()) break;
    const { checks, passed, mismatches } = await playScenario(servers, name, scenario);
    report.corpus.scenarios += 1;
    report.corpus.scenariosPassed += mismatches.length === 0 ? 1 : 0;
    report.corpus.checks += checks;
    report.corpus.passed += passed;
    report.mismatches.push(...mismatches);
  }
  if (ops > 0 && fuzzFamilies().includes(name) && !shouldStop()) {
    const { mismatches, ...counts } = await fuzzFamily(servers, name, { seed, ops, bail });
    report.fuzz = counts;
    report.mismatches.push(...mismatches);
  }
  report.seconds = (Date.now() - startedAt) / 1_000;
  return report;
}

const clip = (text: string, length = 300): string => (text.length > length ? `${text.slice(0, length)}... (${text.length} chars)` : text);

function printMismatch({ family, origin, command, redis, engine, reproduction }: Mismatch): void {
  console.log(`\n[${family}] ${origin}\n  command  ${clip(command)}\n  redis    ${clip(redis)}\n  engine   ${clip(engine)}`);
  if (reproduction && reproduction.length > 1) {
    console.log('  reproduce from an empty server');
    for (const line of reproduction) console.log(`    ${clip(line)}`);
  }
}

function printTable(reports: readonly FamilyReport[]): void {
  const ratio = (passed: number, total: number): string => (total === 0 ? '-' : `${passed}/${total}`);
  const rows = reports.map(({ family, corpus, fuzz, mismatches, seconds }) => [
    family,
    ratio(corpus.scenariosPassed, corpus.scenarios),
    ratio(corpus.passed, corpus.checks),
    ratio(fuzz.passed, fuzz.ops),
    String(mismatches.length),
    seconds.toFixed(1)
  ]);
  const table = [['family', 'scenarios', 'checks', 'fuzzed', 'mismatches', 'seconds'], ...rows];
  const widths = table[0]!.map((_, column) => Math.max(...table.map((row) => row[column]!.length)));
  console.log();
  for (const row of table) {
    console.log(row.map((cell, column) => (column === 0 ? cell.padEnd(widths[0]!) : cell.padStart(widths[column]!))).join('  '));
  }
}

async function main(): Promise<number> {
  const options = readOptions();
  await measureClockSkew(options.servers);

  const reports: FamilyReport[] = [];
  for (const name of options.families) {
    const report = await testFamily(name, options);
    reports.push(report);
    report.mismatches.forEach(printMismatch);
    if (options.bail && report.mismatches.length > 0) break;
  }
  printTable(reports);

  const mismatches = reports.reduce((sum, report) => sum + report.mismatches.length, 0);
  console.log(mismatches === 0 ? '\nNo mismatches.' : `\n${mismatches} mismatches.`);
  if (options.json) {
    const { servers, seed, ops } = options;
    await writeFile(options.json, `${JSON.stringify({ servers, seed, ops, mismatches, families: reports }, null, 2)}\n`);
  }
  return mismatches === 0 ? 0 : 1;
}

main().then(
  (status) => {
    process.exitCode = status;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message || String(error) : error);
    process.exitCode = 2;
  }
);
