import { ruleFor } from './compare.js';
import { auditCommands, GRAMMARS, PASS_THROUGH_SCRIPT, randomCommand } from './grammar.js';
import { Pair, type Mismatch, type Servers } from './play.js';
import { Random } from './random.js';
import { formatCommand, formatReply, isScalar, type Reply } from './resp.js';

/** Commands per episode. Every episode starts empty, which keeps reproductions short to find. */
const EPISODE_OPS = 200;
/** Share of episodes that switch the connection to RESP3 first. */
const RESP3_SHARE = 0.25;
/** An engine this wrong in one episode teaches nothing more from the rest of it. */
const MAX_MISMATCHES_PER_EPISODE = 25;

/** Nothing in the grammar blocks, so a slow answer is a lost one. */
const REPLY_TIMEOUT_MS = 1_500;

interface Difference {
  index: number;
  replies: [redis: Reply, engine: Reply];
}

export interface FuzzResult {
  /** Commands generated, and how many of them were answered identically. */
  ops: number;
  passed: number;
  mismatches: Mismatch[];
}

export interface FuzzOptions {
  seed: string;
  ops: number;
  bail: boolean;
}

/** Runs the commands from an empty keyspace on a fresh connection, pipelined, up to the first difference. */
async function firstDifference(servers: Servers, commands: readonly string[][]): Promise<Difference | undefined> {
  const pair = await Pair.open(servers);
  try {
    pair.send(['FLUSHALL'], ...commands);
    await pair.both((connection) => connection.next(REPLY_TIMEOUT_MS));
    for (const [index, argv] of commands.entries()) {
      const replies = await pair.both((connection) => connection.next(REPLY_TIMEOUT_MS));
      const inner = argv[1] === PASS_THROUGH_SCRIPT ? ruleFor(argv.slice(3)) : undefined;
      if (!pair.rules.next(argv, replies[0], inner)(...replies)) return { index, replies };
    }
    return undefined;
  } finally {
    pair.close();
  }
}

/** Groups mismatches with the same cause: same command, same kind of disagreement. */
function signature(argv: readonly string[], [redis, engine]: Difference['replies']): string {
  const kind = (reply: Reply): string => (reply.type === 'error' && isScalar(reply) ? reply.value : reply.type);
  return [argv[0]!.toUpperCase(), kind(redis), kind(engine)].join('|');
}

/**
 * Delta debugging: drops ever smaller runs of commands while the last one still disagrees in the
 * same way. The result is minimal in that no single remaining command can be left out.
 */
async function shrink(servers: Servers, commands: string[][], wanted: string): Promise<string[][]> {
  const last = commands.at(-1)!;
  let prefix = commands.slice(0, -1);
  const stillFails = async (candidate: string[][]): Promise<boolean> => {
    const difference = await firstDifference(servers, [...candidate, last]);
    return difference?.index === candidate.length && signature(last, difference.replies) === wanted;
  };

  let size = Math.ceil(prefix.length / 2);
  while (size >= 1 && prefix.length > 0) {
    let removed = false;
    for (let start = 0; start < prefix.length; ) {
      const candidate = prefix.toSpliced(start, size);
      if (await stillFails(candidate)) {
        prefix = candidate;
        removed = true;
      } else {
        start += size;
      }
    }
    if (size === 1 && !removed) break;
    size = size === 1 ? 1 : Math.ceil(size / 2);
  }
  return [...prefix, last];
}

/** Commands of the family that the engine does not know at all; fuzzing them would only add noise. */
async function findMissingCommands(servers: Servers, family: string): Promise<Mismatch[]> {
  const missing: Mismatch[] = [];
  for (const name of Object.keys(GRAMMARS[family]!.commands)) {
    const difference = await firstDifference(servers, [[name]]);
    if (!difference) continue;
    const [redis, engine] = difference.replies.map(formatReply) as [string, string];
    if (/unknown command|unsupported|not supported/i.test(engine)) {
      missing.push({ family, origin: 'fuzz probe', command: name, redis, engine, reproduction: [name] });
    }
  }
  return missing;
}

export const fuzzFamilies = (): string[] => Object.keys(GRAMMARS);

export async function fuzzFamily(servers: Servers, family: string, options: FuzzOptions): Promise<FuzzResult> {
  const mismatches = await findMissingCommands(servers, family);
  const missing = new Set(mismatches.map((mismatch) => mismatch.command));
  const known = new Set<string>();
  const result: FuzzResult = { ops: 0, passed: 0, mismatches };
  if (options.bail && mismatches.length > 0) return result;

  for (let episode = 0; result.ops < options.ops; episode += 1) {
    const random = new Random(`${options.seed}/${family}/${episode}`);
    const generated = Array.from({ length: Math.min(EPISODE_OPS, options.ops - result.ops) }, () => randomCommand(family, random));
    result.ops += generated.length;

    const usable = generated.filter((argv) => !missing.has(argv[0]!));
    let commands = random.chance(RESP3_SHARE) ? [['HELLO', '3'], ...usable] : usable;
    const audit = auditCommands();
    let failed = 0;

    // Each round removes the command that disagreed, so one bug does not hide the rest of the episode.
    for (;;) {
      const sequence = [...commands, ...audit];
      const difference = await firstDifference(servers, sequence);
      if (!difference) break;
      failed += 1;

      const { index, replies } = difference;
      const argv = sequence[index]!;
      const cause = signature(argv, replies);
      if (!known.has(cause)) {
        known.add(cause);
        const [redis, engine] = replies.map(formatReply) as [string, string];
        const reproduction = (await shrink(servers, sequence.slice(0, index + 1), cause)).map(formatCommand);
        const origin = `seed ${options.seed}, episode ${episode}, step ${index}`;
        mismatches.push({ family, origin, command: formatCommand(argv), redis, engine, reproduction });
        if (options.bail) return result;
      }
      // Past the generated commands only the final state differs, and it cannot be repaired.
      const unexplored = commands.length - index;
      if (unexplored <= 0) break;
      if (failed >= MAX_MISMATCHES_PER_EPISODE) {
        failed += unexplored - 1;
        break;
      }
      commands = commands.toSpliced(index, 1);
    }
    result.passed += Math.max(0, usable.length - failed);
  }
  return result;
}
