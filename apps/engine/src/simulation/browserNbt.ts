/**
 * Browser replacement for `prismarine-nbt`, aliased in by `apps/web/next.config.ts`.
 * The item codec only needs `simplify`; the full package would ship a protocol compiler
 * and zlib polyfills to every visitor. `simulation.test.ts` keeps it equal to the original.
 */
interface NbtTag {
  type: string;
  value: unknown;
}

function simplifyValue(value: unknown, type: string): unknown {
  if (type === 'compound') {
    return Object.fromEntries(
      Object.entries(value as Record<string, NbtTag>).map(([key, tag]) => [key, simplify(tag)])
    );
  }
  if (type === 'list') {
    const list = value as { type: string; value: unknown[] };
    return list.value.map((item) => simplifyValue(item, list.type));
  }
  return value;
}

function simplify(tag: NbtTag): unknown {
  return simplifyValue(tag.value, tag.type);
}

export default { simplify };
