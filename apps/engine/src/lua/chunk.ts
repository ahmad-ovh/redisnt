import type { FunctionProto } from './bytecode.js';
import { compileFunction } from './compiler.js';
import { LuaError } from './errors.js';
import { displayName } from './lexer.js';
import { parse } from './parser.js';

/** A compiled script. It holds no state, so one chunk can be cached and run in many states. */
export class Chunk {
  constructor(readonly proto: FunctionProto) {}
}

/**
 * Compiles Lua source, given as a byte string.
 *
 * `chunkName` follows Lua's convention: a leading `@` or `=` marks a name to show in
 * messages as it is, anything else is taken for the source text itself. Syntax errors
 * are thrown as {@link LuaError}.
 */
export function compile(source: string, chunkName = '@user_script'): Chunk {
  const name = displayName(chunkName);
  try {
    return new Chunk(compileFunction(parse(source, name), name));
  } catch (error) {
    // The parser limits nesting, but a chain like a.b.c... can still be long enough to
    // exhaust the stack while the compiler walks it.
    if (error instanceof RangeError) throw new LuaError(`${name}:1: chunk has too many syntax levels`);
    throw error;
  }
}
