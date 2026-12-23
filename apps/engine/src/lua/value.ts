import type { FunctionProto } from './bytecode.js';
import type { LuaTable } from './table.js';

/**
 * How Lua values map onto JavaScript ones:
 *
 *   nil      -> undefined
 *   boolean  -> boolean
 *   number   -> number (Lua 5.1 only has doubles)
 *   string   -> string holding one byte (0-255) per UTF-16 unit
 *
 * Everything else is an instance of one of the classes below, so values can sit
 * in the VM's registers without a wrapper object.
 */
export type LuaValue =
  | undefined
  | boolean
  | number
  | string
  | LuaTable
  | LuaFunction
  | LuaUserdata
  | LuaThread;

let lastObjectId = 0;

/** Base of every value with identity. Real Lua uses the address; we hand out ids on demand. */
export abstract class LuaObject {
  private assignedId = 0;

  /** A stable stand-in for the object's memory address, used for hashing and `tostring`. */
  get id(): number {
    if (this.assignedId === 0) this.assignedId = ++lastObjectId;
    return this.assignedId;
  }

  /** Formats the id the way glibc's `%p` prints a heap pointer. */
  get address(): string {
    return `0x${(0x7f0000000000 + this.id * 32).toString(16)}`;
  }
}

export abstract class LuaFunction extends LuaObject {}

/** The signature of a function implemented by the host. Missing results read as nil. */
export type HostCallback = (args: LuaValue[]) => LuaValue[];

export class HostFunction extends LuaFunction {
  constructor(readonly name: string, readonly invoke: HostCallback) {
    super();
  }
}

/**
 * A heap cell for a local variable that some inner function captures.
 *
 * The parser knows which locals are captured before any code is emitted, so only
 * those pay for the indirection. This replaces the open/closed upvalue machinery
 * of the C implementation: a block that runs again simply creates a new Box.
 */
export class Box {
  constructor(public value: LuaValue) {}
}

export class LuaClosure extends LuaFunction {
  constructor(
    readonly proto: FunctionProto,
    readonly upvalues: Box[],
    /** The table that global names resolve against; `setfenv` replaces it. */
    public env: LuaTable
  ) {
    super();
  }
}

export class LuaUserdata extends LuaObject {
  constructor(public metatable?: LuaTable) {
    super();
  }
}

/** The light userdata NULL that cjson uses for JSON's null. */
export const NULL_POINTER = new LuaUserdata();

/** One activation of a Lua function. Records are pooled per thread, hence mutable. */
export class Frame {
  closure!: LuaClosure;
  /** Index in the thread's stack of register 0. The called function sits just below it. */
  base = 0;
  /** Offset of the instruction being executed, or of the call this frame is waiting on. */
  pc = 0;
  /** How many results the caller asked for, or -1 for all of them. */
  wanted = 0;
  varargs: LuaValue[] = NO_VALUES;
  /** Frames this one replaced through tail calls. They still count as stack levels. */
  tailCalls = 0;
  /** True when a host function or a metamethod entered the VM through this frame. */
  isEntry = false;
  /** For entry frames: the number of host functions between this frame and the one below. */
  hostsBelow = 0;
}

export const NO_VALUES: LuaValue[] = [];

export type ThreadStatus = 'suspended' | 'running' | 'normal' | 'dead';

/** A coroutine, or the main thread: a register stack plus a stack of frames. */
export class LuaThread extends LuaObject {
  readonly stack: (LuaValue | Box)[] = [];
  readonly frames: Frame[] = [];
  /** The number of live entries in `frames`. */
  depth = 0;
  /** End of an open-ended value list, for instructions whose operand count is dynamic. */
  top = 0;
  status: ThreadStatus = 'suspended';
  started = false;

  /** `body` is undefined for the main thread, which can never be resumed. */
  constructor(readonly body?: LuaFunction) {
    super();
  }
}

export function typeName(value: LuaValue): string {
  switch (typeof value) {
    case 'undefined':
      return 'nil';
    case 'boolean':
      return 'boolean';
    case 'number':
      return 'number';
    case 'string':
      return 'string';
  }
  if (value instanceof LuaFunction) return 'function';
  if (value instanceof LuaThread) return 'thread';
  if (value instanceof LuaUserdata) return 'userdata';
  return 'table';
}

/** Far more than any value in the store, and small enough that no single call on a string takes long. */
export const MAX_STRING_LENGTH = 2 ** 24;
