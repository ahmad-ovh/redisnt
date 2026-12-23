/**
 * A Lua 5.1 implementation for running Redis scripts: compiler, virtual machine and the
 * libraries Redis bundles. It has no dependencies and runs in browsers as well as Node.
 *
 * Strings are byte strings throughout, with one byte per character. Convert text to
 * UTF-8 bytes before passing it in.
 */
import { LuaTable } from './table.js';
import { HostFunction, type HostCallback, type LuaValue } from './value.js';

export { compile, type Chunk } from './chunk.js';
export { HostAbort, LuaError, RaisedError } from './errors.js';
export { formatNumber, parseNumber } from './numbers.js';
export { createState, type LuaState, type StateOptions } from './state.js';
export { LuaTable } from './table.js';
export { HostFunction, LuaFunction, NULL_POINTER, typeName, type HostCallback, type LuaValue } from './value.js';

/** Wraps a JavaScript function so that scripts can call it. */
export function hostFunction(name: string, callback: HostCallback): HostFunction {
  return new HostFunction(name, callback);
}

/** A table holding `values` at 1, 2, 3 and so on. */
export function arrayTable(values: readonly LuaValue[]): LuaTable {
  return LuaTable.fromArray(values);
}

/** A table with string keys. JavaScript functions become host functions of the same name. */
export function recordTable(fields: Record<string, LuaValue | HostCallback>): LuaTable {
  const table = new LuaTable(0, Object.keys(fields).length);
  for (const [name, value] of Object.entries(fields)) {
    table.set(name, typeof value === 'function' ? new HostFunction(name, value) : value);
  }
  return table;
}
