import type { LuaTable } from '../table.js';
import { createLibrary } from './args.js';

/** `os.clock` only: the rest of the library would let a script reach outside the sandbox. */
export function createOsLibrary(): LuaTable {
  const started = Date.now();
  return createLibrary({
    clock: () => [(Date.now() - started) / 1000]
  });
}
