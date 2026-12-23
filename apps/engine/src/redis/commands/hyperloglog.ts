import { RESP_OK, respInt, type RespValue } from '../../resp/codec.js';
import { HyperLogLog } from '../hyperLogLog.js';
import { ALL_KEYS, ONE_KEY, type CommandContext, type DataCommand } from './spec.js';

function load({ ks }: CommandContext, key: string): HyperLogLog | undefined {
  const raw = ks.read(key, 'string');
  return raw === undefined ? undefined : HyperLogLog.parse(raw);
}

/** Keeps the expiry: Redis changes the string in place. */
function save({ ks }: CommandContext, key: string, hll: HyperLogLog): void {
  ks.putString(key, hll.serialize(), ks.peek(key)?.expireAt ?? null);
}

function pfadd(ctx: CommandContext): RespValue {
  const [key, ...elements] = ctx.args;
  const existing = load(ctx, key);
  const hll = existing ?? HyperLogLog.empty();
  const changed = elements.filter((element) => hll.add(element)).length > 0;
  if (existing && !changed) return respInt(0);
  save(ctx, key, hll);
  return respInt(1);
}

function pfcount(ctx: CommandContext): RespValue {
  const union = HyperLogLog.empty();
  for (const key of ctx.args) {
    const hll = load(ctx, key);
    if (hll) union.merge(hll);
  }
  return respInt(union.count());
}

function pfmerge(ctx: CommandContext): RespValue {
  const union = HyperLogLog.empty();
  for (const key of ctx.args) {
    const hll = load(ctx, key);
    if (hll) union.merge(hll);
  }
  save(ctx, ctx.args[0], union);
  return RESP_OK;
}

export const hyperLogLogCommands: DataCommand[] = [
  { name: 'PFADD', arity: -2, flags: ['write', 'denyoom', 'fast'], keys: ONE_KEY, home: 'string', run: pfadd },
  { name: 'PFCOUNT', arity: -2, flags: ['readonly'], keys: ALL_KEYS, home: 'string', run: pfcount },
  { name: 'PFMERGE', arity: -2, flags: ['write', 'denyoom'], keys: ALL_KEYS, home: 'string', run: pfmerge }
];
