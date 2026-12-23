/**
 * The notation used by the hand written corpora in `cases/`. A scenario is a transcript, one step
 * per line, using redis-cli quoting:
 *
 *   SET k "a\x00b"           send a command on the default client and compare the reply
 *   b> BLPOP q 0 &           client `b` sends without waiting for the reply
 *   b> <                     compare the next reply (or pushed message) `b` receives
 *   b> <!                    check that `b` receives nothing for a moment
 *   SORT s BY nosort ~unordered
 *                            compare under another rule from `lib/compare.ts`
 *   @200 RPUSH l item{i}     repeat, with {i} counting from 0
 *   *SSCAN s 0 COUNT 5       follow the cursor to the end and compare everything collected
 *   sleep 50                 let time pass on both servers
 *   # text                   comment
 */
import { isRuleName, namedRule, type Rule } from './compare.js';

export type Step =
  | { kind: 'command'; client: string; argv: string[]; background: boolean; rule?: Rule }
  | { kind: 'receive'; client: string }
  | { kind: 'silence'; client: string }
  | { kind: 'iterate'; client: string; argv: string[] }
  | { kind: 'sleep'; ms: number };

export interface Scenario {
  name: string;
  steps: Array<{ source: string; step: Step }>;
}

export interface Family {
  name: string;
  scenarios: Scenario[];
}

const DEFAULT_CLIENT = 'a';
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b' };

interface Token {
  text: string;
  quoted: boolean;
}

/** Splits a line the way redis-cli does: "double" with escapes, 'single' without. */
function tokenize(line: string): Token[] {
  const pattern = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/gy;
  const tokens: Token[] = [];
  let position = 0;
  while (position < line.length) {
    if (line[position] === ' ') {
      position += 1;
      continue;
    }
    pattern.lastIndex = position;
    const match = pattern.exec(line);
    if (!match) throw new Error(`Unbalanced quotes: ${line}`);
    const [whole, double, single, bare] = match;
    const text =
      double?.replace(/\\(?:x([0-9a-fA-F]{2})|(.))/g, (_, hex?: string, char?: string) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : (ESCAPES[char!] ?? char!)
      ) ?? single ?? bare!;
    tokens.push({ text, quoted: bare === undefined });
    position += whole.length;
  }
  return tokens;
}

function parseLine(line: string): Step[] {
  const sleep = /^sleep (\d+)$/.exec(line);
  if (sleep) return [{ kind: 'sleep', ms: Number(sleep[1]) }];

  const [, client = DEFAULT_CLIENT, rest = ''] = /^(?:(\w+)> )?(.*)$/.exec(line)!;
  if (rest === '<') return [{ kind: 'receive', client }];
  if (rest === '<!') return [{ kind: 'silence', client }];
  if (rest.startsWith('*')) {
    return [{ kind: 'iterate', client, argv: tokenize(rest.slice(1)).map((token) => token.text) }];
  }

  const [, repeat, command = ''] = /^(?:@(\d+) )?(.*)$/.exec(rest)!;
  const tokens = tokenize(command);
  const takeSuffix = (accepts: (text: string) => boolean): string | undefined => {
    const last = tokens.at(-1);
    return last && !last.quoted && accepts(last.text) ? tokens.pop()!.text : undefined;
  };
  const background = takeSuffix((text) => text === '&') !== undefined;
  const ruleName = takeSuffix((text) => text.startsWith('~') && isRuleName(text.slice(1)))?.slice(1);
  const rule = ruleName && isRuleName(ruleName) ? namedRule(ruleName) : undefined;

  return Array.from({ length: Number(repeat ?? 1) }, (_, i) => ({
    kind: 'command' as const,
    client,
    argv: tokens.map(({ text }) => (repeat ? text.replaceAll('{i}', String(i)) : text)),
    background,
    ...(rule && { rule })
  }));
}

export function scenario(name: string, transcript: string): Scenario {
  const lines = transcript
    .split('\n')
    .map((line) => Buffer.from(line.trim(), 'utf8').toString('latin1'))
    .filter((line) => line !== '' && !line.startsWith('#'));
  return { name, steps: lines.flatMap((source) => parseLine(source).map((step) => ({ source, step }))) };
}

export const family = (name: string, scenarios: Scenario[]): Family => ({ name, scenarios });
