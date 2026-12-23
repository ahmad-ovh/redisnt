import { ArgumentError } from '../errors.js';
import { isStringLike, toNumber, toText } from '../interpreter.js';
import { toInt32, toInt64 } from '../numbers.js';
import { LuaTable } from '../table.js';
import { HostFunction, LuaFunction, typeName, type HostCallback, type LuaValue } from '../value.js';

/**
 * Argument checking for library functions, after the luaL_check* and luaL_opt* family.
 * Indexes are zero-based; error messages count from one, as scripts expect.
 */

function wrongType(args: LuaValue[], index: number, expected: string): ArgumentError {
  const actual = index < args.length ? typeName(args[index]) : 'no value';
  return new ArgumentError(index + 1, `${expected} expected, got ${actual}`);
}

export function checkAny(args: LuaValue[], index: number): LuaValue {
  if (index >= args.length) throw new ArgumentError(index + 1, 'value expected');
  return args[index];
}

export function checkNumber(args: LuaValue[], index: number): number {
  const value = args[index];
  const number = typeof value === 'number' ? value : toNumber(value);
  if (number === undefined) throw wrongType(args, index, 'number');
  return number;
}

/** An integer of pointer size, which is what positions in strings are. */
export function checkInteger(args: LuaValue[], index: number): number {
  return toInt64(checkNumber(args, index));
}

/** A C `int`. Larger values wrap around, just as they do in the original. */
export function checkInt(args: LuaValue[], index: number): number {
  return toInt32(checkNumber(args, index));
}

export function optionalInteger(args: LuaValue[], index: number, fallback: number): number {
  return args[index] === undefined ? fallback : checkInteger(args, index);
}

export function optionalInt(args: LuaValue[], index: number, fallback: number): number {
  return args[index] === undefined ? fallback : checkInt(args, index);
}

/** Numbers are accepted wherever a string is. */
export function checkString(args: LuaValue[], index: number): string {
  const value = args[index];
  if (typeof value === 'string') return value;
  if (isStringLike(value)) return toText(value);
  throw wrongType(args, index, 'string');
}

export function optionalString(args: LuaValue[], index: number, fallback: string): string {
  return args[index] === undefined ? fallback : checkString(args, index);
}

export function checkTable(args: LuaValue[], index: number): LuaTable {
  const value = args[index];
  if (value instanceof LuaTable) return value;
  throw wrongType(args, index, 'table');
}

export function checkFunction(args: LuaValue[], index: number): LuaFunction {
  const value = args[index];
  if (value instanceof LuaFunction) return value;
  throw wrongType(args, index, 'function');
}

export function checkOption<T extends string>(
  args: LuaValue[],
  index: number,
  options: readonly T[],
  fallback?: T
): T {
  if (fallback !== undefined && args[index] === undefined) return fallback;
  const text = checkString(args, index);
  const option = options.find((candidate) => candidate === text);
  if (option === undefined) throw new ArgumentError(index + 1, `invalid option '${text}'`);
  return option;
}

/** Adds functions to a table. The order matters, since it affects traversal with `pairs`. */
export function register(table: LuaTable, functions: Record<string, HostCallback>): LuaTable {
  for (const [name, callback] of Object.entries(functions)) table.set(name, new HostFunction(name, callback));
  return table;
}

export function createLibrary(functions: Record<string, HostCallback>): LuaTable {
  return register(new LuaTable(0, Object.keys(functions).length), functions);
}

/** Where library code reports work that a single call hides, such as walking a nested table. */
export interface Meter {
  spend(steps: number): void;
}
