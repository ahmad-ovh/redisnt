import { compile } from '../chunk.js';
import { ArgumentError, LuaError, RaisedError } from '../errors.js';
import { isStringLike, isTruthy, toNumber, toText, type Interpreter } from '../interpreter.js';
import { formatNumber } from '../numbers.js';
import { LuaTable } from '../table.js';
import {
  Frame,
  HostFunction,
  LuaClosure,
  LuaFunction,
  LuaUserdata,
  NULL_POINTER,
  typeName,
  type LuaValue
} from '../value.js';
import {
  checkAny,
  checkFunction,
  checkInt,
  checkOption,
  checkString,
  checkTable,
  optionalInt,
  optionalString,
  register
} from './args.js';

/** The C API lets a function have at most this many values on its stack. */
const MAX_C_STACK = 8000;

/** Installs the global functions, leaving out those Redis removes (print, dofile, loadfile). */
export function openBase(vm: Interpreter): void {
  const next = new HostFunction('next', (args) => {
    const table = checkTable(args, 0);
    const from = table.positionOf(args[1]);
    if (from === undefined) throw new RaisedError("invalid key to 'next'", 0);
    const position = table.advance(from);
    return position < 0 ? [undefined] : [table.keyAt(position), table.valueAt(position)];
  });
  const ipairsIterator = new HostFunction('ipairs_iterator', (args) => {
    const index = checkInt(args, 1) + 1;
    const value = checkTable(args, 0).get(index);
    return value === undefined ? [] : [index, value];
  });
  vm.nextFunction = next;
  vm.ipairsIterator = ipairsIterator;

  const { globals } = vm;
  globals.set('_G', globals);
  globals.set('_VERSION', 'Lua 5.1');
  globals.set('next', next);

  register(globals, {
    assert(args) {
      if (isTruthy(checkAny(args, 0))) return args;
      throw new RaisedError(optionalString(args, 1, 'assertion failed!'), 0);
    },
    collectgarbage(args) {
      const options = ['collect', 'stop', 'restart', 'count', 'step', 'setpause', 'setstepmul'] as const;
      // Memory belongs to the JavaScript engine. Scripts mostly log this number, so give
      // them a plausible constant rather than something that varies between runs.
      switch (checkOption(args, 0, options, 'collect')) {
        case 'count':
          return [64];
        case 'step':
          return [true];
        case 'setpause':
        case 'setstepmul':
          return [200];
        default:
          return [0];
      }
    },
    error(args) {
      const level = optionalInt(args, 1, 1);
      const [value] = args;
      if (isStringLike(value) && level > 0) throw new RaisedError(toText(value), level);
      throw new LuaError(value);
    },
    gcinfo: () => [64],
    getfenv(args) {
      const target = functionArgument(vm, args, 1);
      return [target instanceof LuaClosure ? target.env : vm.globals];
    },
    getmetatable(args) {
      const metatable = vm.metatableOf(checkAny(args, 0));
      return [metatable?.get('__metatable') ?? metatable];
    },
    ipairs: (args) => [ipairsIterator, checkTable(args, 0), 0],
    load(args) {
      const reader = checkFunction(args, 0);
      const name = optionalString(args, 1, '=(load)');
      try {
        let source = '';
        for (;;) {
          const [piece] = vm.call(reader);
          if (piece === undefined || piece === '') break;
          if (!isStringLike(piece)) throw new LuaError('reader function must return a string');
          source += toText(piece);
        }
        return loadSource(vm, source, name);
      } catch (error) {
        if (error instanceof LuaError) return [undefined, error.value];
        throw error;
      }
    },
    loadstring(args) {
      const source = checkString(args, 0);
      return loadSource(vm, source, optionalString(args, 1, source));
    },
    newproxy: (args) => [new LuaUserdata(proxyMetatable(args[0]))],
    pairs: (args) => [next, checkTable(args, 0), undefined],
    pcall(args) {
      // Redis replaces pcall with its own version, which skips the argument check and then
      // ends up calling the status flag it has already pushed.
      if (args.length === 0) return [false, 'attempt to call a boolean value'];
      try {
        return [true, ...vm.call(args[0], args.slice(1))];
      } catch (error) {
        if (error instanceof LuaError) return [false, ...caughtError(vm, error.value)];
        throw error;
      }
    },
    rawequal: (args) => [checkAny(args, 0) === checkAny(args, 1)],
    rawget(args) {
      const table = checkTable(args, 0);
      return [table.get(checkAny(args, 1))];
    },
    rawset(args) {
      const table = checkTable(args, 0);
      vm.rawSet(table, checkAny(args, 1), checkAny(args, 2));
      return [table];
    },
    select(args) {
      const count = args.length;
      const [selector] = args;
      if (typeof selector === 'string' && selector.startsWith('#')) return [count - 1];
      let index = checkInt(args, 0);
      if (index < 0) index += count;
      else if (index > count) index = count;
      if (index < 1) throw new ArgumentError(1, 'index out of range');
      return args.slice(index);
    },
    setfenv(args) {
      const env = checkTable(args, 1);
      const isLevel = toNumber(args[0]) !== undefined;
      if (isLevel && checkInt(args, 0) === 0) {
        vm.globals = env;
        return [];
      }
      const target = functionArgument(vm, args);
      if (!(target instanceof LuaClosure)) {
        throw new RaisedError("'setfenv' cannot change environment of given object");
      }
      target.env = env;
      return [target];
    },
    setmetatable(args) {
      const table = checkTable(args, 0);
      const metatable = args[1];
      if (args.length < 2 || (metatable !== undefined && !(metatable instanceof LuaTable))) {
        throw new ArgumentError(2, 'nil or table expected');
      }
      if (table.metatable?.get('__metatable') !== undefined) {
        throw new RaisedError('cannot change a protected metatable');
      }
      vm.checkWritable(table);
      table.metatable = metatable;
      return [table];
    },
    tonumber(args) {
      const base = optionalInt(args, 1, 10);
      if (base === 10) return [toNumber(checkAny(args, 0))];
      const text = checkString(args, 0);
      if (base < 2 || base > 36) throw new ArgumentError(2, 'base out of range');
      return [parseUnsigned(text, base)];
    },
    tostring: (args) => [toDisplayString(vm, checkAny(args, 0))],
    type: (args) => [typeName(checkAny(args, 0))],
    unpack(args) {
      const table = checkTable(args, 0);
      const first = optionalInt(args, 1, 1);
      const last = args[2] === undefined ? table.length() : checkInt(args, 2);
      if (first > last) return [];
      const count = last - first + 1;
      if (count + args.length > MAX_C_STACK) throw new RaisedError('too many results to unpack');
      const values = new Array<LuaValue>(count);
      for (let i = 0; i < count; i++) values[i] = table.get(first + i);
      return values;
    },
    xpcall(args) {
      const handler = args[1];
      if (args.length < 2) throw new ArgumentError(2, 'value expected');
      try {
        return [true, ...vm.call(args[0])];
      } catch (error) {
        if (!(error instanceof LuaError)) throw error;
        return [false, handleError(vm, handler, error)];
      }
    }
  });
}

/**
 * What Redis's pcall returns for an error. Commands fail with a table like {err = "..."},
 * but scripts written before Redis 7 expect the message itself. A table without a usable message is followed by
 * whatever its `err` field held, which the C code forgets to pop.
 */
function caughtError(vm: Interpreter, value: LuaValue): LuaValue[] {
  if (!(value instanceof LuaTable)) return [value];
  const message = vm.index(value, 'err');
  return isStringLike(message) ? [message] : [value, message];
}

/**
 * C runs the handler before unwinding, so that it can print a traceback. Redis removes
 * the debug library, which leaves scripts no way to tell that this one runs afterwards.
 */
function handleError(vm: Interpreter, handler: LuaValue, error: LuaError): LuaValue {
  try {
    return vm.call(handler, [error.value])[0];
  } catch (nested) {
    if (nested instanceof LuaError) return 'error in error handling';
    throw nested;
  }
}

function loadSource(vm: Interpreter, source: string, name: string): LuaValue[] {
  try {
    return [new LuaClosure(compile(source, name).proto, [], vm.globals)];
  } catch (error) {
    if (error instanceof LuaError) return [undefined, error.value];
    throw error;
  }
}

/** Resolves the argument of getfenv and setfenv: a function, or the level of a running one. */
function functionArgument(vm: Interpreter, args: LuaValue[], fallback?: number): LuaFunction | undefined {
  const [target] = args;
  if (target instanceof LuaFunction) return target;
  const level = fallback !== undefined ? optionalInt(args, 0, fallback) : checkInt(args, 0);
  if (level < 0) throw new ArgumentError(1, 'level must be non-negative');
  if (level === 0) return undefined;
  if (!vm.hasLevel(level)) throw new ArgumentError(1, 'invalid level');
  const frame: Frame | undefined = vm.frameAtLevel(level);
  return frame?.closure;
}

function proxyMetatable(template: LuaValue): LuaTable | undefined {
  if (template === undefined || template === false) return undefined;
  if (template === true) return new LuaTable();
  if (template instanceof LuaUserdata && template.metatable) return template.metatable;
  throw new ArgumentError(1, 'boolean or proxy expected');
}

function toDisplayString(vm: Interpreter, value: LuaValue): LuaValue {
  const handler = vm.metamethod(value, '__tostring');
  if (handler !== undefined) return vm.call(handler, [value])[0];
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
      return formatNumber(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'undefined':
      return 'nil';
  }
  return `${typeName(value)}: ${value === NULL_POINTER ? '(nil)' : value.address}`;
}

/** C's strtoul: wraps negative input around 2^64 and saturates on overflow. */
function parseUnsigned(text: string, base: number): number | undefined {
  const match = /^[ \t\n\v\f\r]*([+-]?)([0-9a-zA-Z]+)[ \t\n\v\f\r]*(?:\0|$)/.exec(text);
  if (match === null) return undefined;
  const [, sign, body] = match;
  const digits = base === 16 && /^0[xX][0-9a-fA-F]/.test(body) ? body.slice(2) : body;
  let value = 0n;
  for (const digit of digits) {
    const weight = parseInt(digit, 36);
    if (weight >= base) return undefined;
    value = value * BigInt(base) + BigInt(weight);
  }
  const limit = 2n ** 64n;
  if (value >= limit) return Number(limit - 1n);
  return Number(sign === '-' ? BigInt.asUintN(64, -value) : value);
}
