import type { Chunk } from './chunk.js';
import { RaisedError } from './errors.js';
import { Interpreter } from './interpreter.js';
import { openBase } from './lib/base.js';
import { createBitLibrary } from './lib/bit.js';
import { createCjsonLibrary } from './lib/cjson.js';
import { createCmsgpackLibrary } from './lib/cmsgpack.js';
import { createCoroutineLibrary } from './lib/coroutine.js';
import { createMathLibrary, RandomSource } from './lib/math.js';
import { createStringLibrary } from './lib/string.js';
import { createStructLibrary } from './lib/struct.js';
import { createTableLibrary } from './lib/table.js';
import { LuaTable } from './table.js';
import { HostFunction, LuaClosure, LuaFunction, type LuaValue } from './value.js';

export interface StateOptions {
  /**
   * Called regularly while a script runs. Throw from it to stop the script: a HostAbort
   * cannot be caught by the script, a LuaError can.
   */
  onInterrupt?: () => void;
  /** How many loop iterations and function calls pass between two interrupts. Default 100,000. */
  interruptInterval?: number;
  /** Extra globals, such as the `redis` table. Tables in here become read-only for scripts. */
  globals?: Record<string, LuaValue>;
}

/** An isolated Lua world: globals, libraries and the interpreter that runs scripts in it. */
export class LuaState {
  private readonly vm: Interpreter;
  private readonly random = new RandomSource();
  private readonly globalTable: LuaTable;

  constructor(options: StateOptions = {}) {
    this.vm = new Interpreter(options.onInterrupt, options.interruptInterval);
    this.globalTable = this.vm.globals;
    openBase(this.vm);
    const libraries: Record<string, LuaValue> = {
      string: createStringLibrary(this.vm),
      table: createTableLibrary(this.vm),
      math: createMathLibrary(this.random),
      coroutine: createCoroutineLibrary(this.vm),
      cjson: createCjsonLibrary(this.vm),
      cmsgpack: createCmsgpackLibrary(this.vm),
      bit: createBitLibrary(),
      struct: createStructLibrary(),
      ...options.globals
    };
    for (const [name, value] of Object.entries(libraries)) this.globalTable.set(name, value);
    this.protectGlobals();
  }

  /**
   * Runs a chunk, or calls a Lua function value, and returns its results.
   *
   * Script errors are thrown as LuaError. Any other exception raised by a host function
   * comes out unchanged, and leaves the state usable.
   */
  call(target: Chunk | LuaValue, args: LuaValue[] = []): LuaValue[] {
    const isValue = target instanceof LuaFunction || target instanceof LuaTable || typeof target !== 'object';
    if (isValue) return this.vm.call(target as LuaValue, args);
    if ('proto' in target) return this.vm.call(new LuaClosure(target.proto, [], this.vm.globals), args);
    return this.vm.call(target, args);
  }

  /** Counts work the host does on a script's values towards the interrupt. */
  spend(steps: number): void {
    this.vm.spend(steps);
  }

  /** Sets a global from the host, bypassing the protection that applies to scripts. */
  setGlobal(name: string, value: LuaValue): void {
    this.globalTable.set(name, value);
  }

  getGlobal(name: string): LuaValue {
    return this.globalTable.get(name);
  }

  /**
   * Restarts the sequence behind `math.random`. Call this between scripts when reusing a
   * state, so that each one sees the same numbers. New states start out seeded.
   */
  resetRandom(): void {
    this.random.seed(0);
  }

  /** Makes the globals and everything reachable from them read-only, as Redis 7 does. */
  private protectGlobals(): void {
    const metatable = new LuaTable();
    metatable.set(
      '__index',
      new HostFunction('__index', ([, name]) => {
        const shown = typeof name === 'string' ? name : String(name);
        throw new RaisedError(`Script attempted to access nonexistent global variable '${shown}'`);
      })
    );
    this.globalTable.metatable = metatable;
    freeze(this.globalTable);
  }
}

export function createState(options?: StateOptions): LuaState {
  return new LuaState(options);
}

/** Marks a table and all tables reachable from it as read-only for scripts. */
function freeze(table: LuaTable): void {
  if (table.readonly) return;
  table.readonly = true;
  if (table.metatable) freeze(table.metatable);
  for (const [, value] of table.entries()) {
    if (value instanceof LuaTable) freeze(value);
  }
}
