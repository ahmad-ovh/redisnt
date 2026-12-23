import type { LuaValue } from './value.js';

/**
 * Base class for exceptions that belong to the host rather than to the script.
 *
 * `pcall`, `xpcall` and coroutines only ever catch {@link LuaError}, so anything
 * else unwinds straight through the script. Extending this class makes that intent
 * explicit at the throw site: the engine uses it to abandon a run and start over
 * once missing data has been fetched, and to kill scripts.
 */
export class HostAbort extends Error {
  constructor(message = 'script aborted by host') {
    super(message);
    this.name = new.target.name;
  }
}

/** A Lua error in flight. `value` is what `pcall` returns; any Lua value is allowed. */
export class LuaError extends Error {
  /** Line of the innermost Lua function when the error was raised, if there was one. */
  line?: number;
  /** Name of the chunk that line belongs to, without the leading `@` or `=`. */
  source?: string;

  constructor(readonly value: LuaValue) {
    super(typeof value === 'string' ? value : `(error object is a ${value === undefined ? 'nil' : typeof value} value)`);
    this.name = 'LuaError';
  }
}

/**
 * An error raised by a host function, before its position is known.
 *
 * Library code does not know who called it, so it throws one of these and the VM
 * turns it into a {@link LuaError} prefixed with "chunk:line:" while the call stack
 * is still intact. `level` has the meaning of the second argument to Lua's `error`.
 */
export class RaisedError extends Error {
  constructor(message: string, readonly level = 1) {
    super(message);
    this.name = 'RaisedError';
  }
}

/** A complaint about one argument. The VM adds the function's name, taken from the call site. */
export class ArgumentError extends RaisedError {
  constructor(readonly position: number, readonly detail: string) {
    super(`bad argument #${position} (${detail})`);
    this.name = 'ArgumentError';
  }
}
