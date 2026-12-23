import { INSTRUCTION_SIZE, type OperandName } from './bytecode.js';
import { ArgumentError, LuaError, RaisedError } from './errors.js';
import { formatNumber, parseNumber } from './numbers.js';
import { LuaTable } from './table.js';
import {
  MAX_STRING_LENGTH,
  Box,
  Frame,
  HostFunction,
  LuaClosure,
  LuaFunction,
  LuaThread,
  LuaUserdata,
  NO_VALUES,
  typeName,
  type LuaValue
} from './value.js';

/**
 * Opcodes, with R for a register, K for a constant and RK for an operand that can be
 * either. Jump targets are absolute code offsets.
 *
 * This enum has to stay in the same file as the dispatch loop. esbuild (and so tsx)
 * compiles one file at a time and only inlines const enums it can see; case labels
 * that are not literals would turn the jump table into a chain of comparisons.
 */
export const enum Op {
  /** R[A] = RK[B] */
  Move,
  /** R[A] .. R[A+B-1] = nil */
  LoadNil,
  /** R[A] = B != 0; skip the next instruction if C */
  LoadBoolean,
  /** R[A] = new Box(R[A]) */
  NewBox,
  /** R[A] = R[B].value */
  GetBox,
  /** R[A].value = RK[B] */
  SetBox,
  /** R[A] = upvalue[B] */
  GetUpvalue,
  /** upvalue[A] = RK[B] */
  SetUpvalue,
  /** R[A] = env[K[B]] */
  GetGlobal,
  /** env[K[A]] = RK[B] */
  SetGlobal,
  /** R[A] = RK[B][RK[C]] */
  GetIndex,
  /** RK[A][RK[B]] = RK[C] */
  SetIndex,
  /** R[A+1] = R[B]; R[A] = R[B][K[C]] */
  Self,
  /** R[A] = {}, sized for B array and C hash entries */
  NewTable,
  /** R[A][C+i] = R[A+i] for i in 1..B, or up to the open end if B is 0 */
  SetList,
  /** R[A] = RK[B] op RK[C] */
  Add,
  Subtract,
  Multiply,
  Divide,
  Modulo,
  Power,
  /** R[A] = op RK[B] */
  Negate,
  Not,
  Length,
  /** R[A] = R[B] .. (...) .. R[B+C-1] */
  Concat,
  /** goto A */
  Jump,
  /** goto A, backwards; counts towards the interrupt budget */
  Loop,
  /** if R[B] then goto A */
  JumpIfTrue,
  JumpIfFalse,
  /** if RK[B] op RK[C] then goto A */
  JumpIfEqual,
  JumpIfNotEqual,
  JumpIfLess,
  JumpIfNotLess,
  JumpIfLessEqual,
  JumpIfNotLessEqual,
  /** R[A], ... = R[A](R[A+1], ...) with B-1 arguments and C-1 results; 0 means open */
  Call,
  TailCall,
  /** return R[A], ... with B-1 values, or up to the open end if B is 0 */
  Return,
  /** Checks the loop's numbers, steps back once, goto B */
  ForPrepare,
  /** R[A] += R[A+2]; if still within R[A+1] then R[A+3] = R[A], goto B */
  ForLoop,
  /** R[A+3], ... = R[A](R[A+1], R[A+2]) with C results; if R[A+3] ~= nil then R[A+2] = R[A+3], goto B */
  ForCall,
  /** R[A] = closure of prototype B */
  Closure,
  /** R[A], ... = varargs, B-1 of them; 0 means all */
  Vararg,
  /** R[A] = the varargs as a table with a count in `n` (the 5.0-style `arg`) */
  PackVarargs
}

/** Lua gives up when its array of 16384 call records is full; a few are not the script's own. */
const MAX_FRAMES = 16381;

/**
 * Limit on calls that go through JavaScript: metamethods, callbacks from library
 * functions, pcall and coroutines. Plain Lua calls do not count, since those only push
 * a Frame. The value is LUAI_MAXCCALLS and also keeps the JavaScript stack safe.
 */
const MAX_NESTED_CALLS = 200;

const MAX_METATABLE_CHAIN = 100;

/** How many loop iterations and calls pass between checks when nobody asked to be called. */
const IDLE_BUDGET = 2 ** 30;

type ArithmeticOp = Op.Add | Op.Subtract | Op.Multiply | Op.Divide | Op.Modulo | Op.Power | Op.Negate;

const ARITHMETIC_EVENTS: Record<ArithmeticOp, string> = {
  [Op.Add]: '__add',
  [Op.Subtract]: '__sub',
  [Op.Multiply]: '__mul',
  [Op.Divide]: '__div',
  [Op.Modulo]: '__mod',
  [Op.Power]: '__pow',
  [Op.Negate]: '__unm'
};

/**
 * Executes bytecode.
 *
 * Calls between Lua functions stay inside one activation of {@link run}: they push a
 * Frame and carry on, so script recursion is not limited by the JavaScript stack.
 * Whatever has to pass through host code (metamethods, `pcall`, `table.sort` callbacks,
 * `coroutine.resume`) starts a nested activation. Each coroutine has its own stack, and
 * yielding returns from its activation while leaving that stack in place.
 */
export class Interpreter {
  /** Shared by all strings; the string library puts its functions in here. */
  stringMetatable: LuaTable | undefined;
  /** The environment given to newly loaded chunks. */
  globals = new LuaTable();

  /** Library functions the VM recognises, because a direct implementation is much faster. */
  nextFunction: HostFunction | undefined;
  ipairsIterator: HostFunction | undefined;
  /** Yielding has to leave the VM loop, so the VM performs it instead of calling this. */
  yieldFunction: HostFunction | undefined;

  private thread = new LuaThread();
  private nestedCalls = 0;
  /** How many host functions are active above the topmost Lua frame. */
  private activeHosts = 0;
  private budget = IDLE_BUDGET;

  constructor(
    private readonly onInterrupt?: () => void,
    private readonly interruptInterval = 100_000
  ) {
    this.thread.status = 'running';
    if (onInterrupt) this.budget = interruptInterval;
  }

  get currentThread(): LuaThread {
    return this.thread;
  }

  // Calls

  /** Calls any callable value. Script errors surface as {@link LuaError}. */
  call(callee: LuaValue, args: LuaValue[] = []): LuaValue[] {
    const hosts = this.activeHosts;
    if (this.nestedCalls >= MAX_NESTED_CALLS - 1) throw this.runtimeError('C stack overflow');
    this.nestedCalls++;
    try {
      if (callee instanceof HostFunction) {
        this.activeHosts = hosts + 1;
        return callee.invoke(args);
      }
      if (callee instanceof LuaClosure) {
        this.activeHosts = 0;
        return this.enter(this.thread, callee, args, hosts);
      }
      const handler = this.metamethod(callee, '__call');
      if (!(handler instanceof LuaFunction)) throw this.runtimeError(`attempt to call a ${typeName(callee)} value`);
      return this.call(handler, [callee, ...args]);
    } catch (error) {
      throw this.toLuaError(error);
    } finally {
      this.nestedCalls--;
      this.activeHosts = hosts;
    }
  }

  /**
   * Resumes a coroutine and returns what it yields or returns. Its status afterwards
   * tells the two apart. Errors propagate and leave the coroutine dead.
   */
  resume(thread: LuaThread, args: LuaValue[]): LuaValue[] {
    if (thread.status !== 'suspended') throw new LuaError(`cannot resume ${thread.status} coroutine`);
    if (this.nestedCalls >= MAX_NESTED_CALLS - 1) throw this.runtimeError('C stack overflow');

    const resumer = this.thread;
    const hosts = this.activeHosts;
    resumer.status = 'normal';
    thread.status = 'running';
    this.thread = thread;
    this.activeHosts = 0;
    this.nestedCalls++;
    try {
      let results: LuaValue[];
      if (thread.started) {
        this.finishYield(thread, args);
        results = this.execute(thread, 1);
      } else {
        thread.started = true;
        results =
          thread.body instanceof LuaClosure ? this.enter(thread, thread.body, args, 0) : this.call(thread.body, args);
      }
      // `run` changes the status when it stops at a yield, which TypeScript cannot see.
      if ((thread.status as string) !== 'suspended') thread.status = 'dead';
      return results;
    } catch (error) {
      thread.status = 'dead';
      throw error;
    } finally {
      this.nestedCalls--;
      this.activeHosts = hosts;
      this.thread = resumer;
      resumer.status = 'running';
    }
  }

  /** Completes the call to `coroutine.yield` that suspended the thread. */
  private finishYield(thread: LuaThread, values: LuaValue[]): void {
    const frame = thread.frames[thread.depth - 1];
    const { code } = frame.closure.proto;
    const wanted = code[frame.pc] === Op.TailCall ? -1 : code[frame.pc + 3] - 1;
    storeResults(thread, frame.base + code[frame.pc + 1], values, wanted);
    frame.pc += INSTRUCTION_SIZE;
  }

  /** Runs a Lua function from host code, above whatever the thread is doing. */
  private enter(thread: LuaThread, closure: LuaClosure, args: LuaValue[], hosts: number): LuaValue[] {
    const caller = thread.depth > 0 ? thread.frames[thread.depth - 1] : undefined;
    const slot = caller === undefined ? 0 : caller.base + caller.closure.proto.registerCount;
    growStack(thread, slot + 1 + args.length);
    thread.stack[slot] = closure;
    for (let i = 0; i < args.length; i++) thread.stack[slot + 1 + i] = args[i];

    const frame = this.pushFrame(thread, closure, slot + 1, args.length, -1);
    frame.isEntry = true;
    frame.hostsBelow = hosts;
    return this.execute(thread, thread.depth);
  }

  /** Runs until the frame at `entryDepth` returns, and drops that frame if it fails. */
  private execute(thread: LuaThread, entryDepth: number): LuaValue[] {
    try {
      return this.run(thread, entryDepth);
    } catch (error) {
      const translated = this.toLuaError(error);
      thread.depth = entryDepth - 1;
      throw translated;
    }
  }

  /** Expects the arguments on the stack from `base` onwards. */
  private pushFrame(thread: LuaThread, closure: LuaClosure, base: number, count: number, wanted: number): Frame {
    if (thread.depth >= MAX_FRAMES) throw this.runtimeError('stack overflow');
    const frame = (thread.frames[thread.depth++] ??= new Frame());
    frame.isEntry = false;
    frame.tailCalls = 0;
    frame.wanted = wanted;
    this.bindFrame(thread, frame, closure, base, count);
    return frame;
  }

  private bindFrame(thread: LuaThread, frame: Frame, closure: LuaClosure, base: number, count: number): void {
    const { parameterCount, isVararg, registerCount } = closure.proto;
    const { stack } = thread;
    growStack(thread, base + registerCount);
    frame.closure = closure;
    frame.base = base;
    frame.pc = 0;
    frame.varargs =
      isVararg && count > parameterCount
        ? (stack.slice(base + parameterCount, base + count) as LuaValue[])
        : NO_VALUES;
    for (let i = count; i < parameterCount; i++) stack[base + i] = undefined;
  }

  // The dispatch loop

  private run(thread: LuaThread, entryDepth: number): LuaValue[] {
    const { frames } = thread;
    // Registers of captured variables hold a Box. The compiler knows which ones those are,
    // so the casts below are safe and everything else can be treated as a plain value.
    const stack = thread.stack as LuaValue[];

    // Runs once per change of frame, to reload the state the inner loop keeps in variables.
    // Anything that can raise an error or leave the frame stores `pc` back first.
    enterFrame: for (;;) {
      const frame = frames[thread.depth - 1];
      const { closure, base } = frame;
      const { proto, upvalues } = closure;
      const { code, constants } = proto;
      let { pc } = frame;

      for (;;) {
        switch (code[pc] as Op) {
          case Op.Move: {
            const b = code[pc + 2];
            stack[base + code[pc + 1]] = b < 0 ? constants[~b] : stack[base + b];
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.LoadNil: {
            const first = base + code[pc + 1];
            const end = first + code[pc + 2];
            for (let i = first; i < end; i++) stack[i] = undefined;
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.LoadBoolean:
            stack[base + code[pc + 1]] = code[pc + 2] !== 0;
            pc += code[pc + 3] !== 0 ? 2 * INSTRUCTION_SIZE : INSTRUCTION_SIZE;
            continue;

          case Op.NewBox: {
            const a = base + code[pc + 1];
            (stack as unknown[])[a] = new Box(stack[a]);
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.GetBox:
            stack[base + code[pc + 1]] = (stack[base + code[pc + 2]] as unknown as Box).value;
            pc += INSTRUCTION_SIZE;
            continue;
          case Op.SetBox: {
            const b = code[pc + 2];
            (stack[base + code[pc + 1]] as unknown as Box).value = b < 0 ? constants[~b] : stack[base + b];
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.GetUpvalue:
            stack[base + code[pc + 1]] = upvalues[code[pc + 2]].value;
            pc += INSTRUCTION_SIZE;
            continue;
          case Op.SetUpvalue: {
            const b = code[pc + 2];
            upvalues[code[pc + 1]].value = b < 0 ? constants[~b] : stack[base + b];
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.GetGlobal: {
            const name = constants[~code[pc + 2]];
            let value = closure.env.get(name);
            if (value === undefined) {
              frame.pc = pc;
              value = this.index(closure.env, name);
            }
            stack[base + code[pc + 1]] = value;
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.SetGlobal: {
            const b = code[pc + 2];
            frame.pc = pc;
            this.setIndex(closure.env, constants[~code[pc + 1]], b < 0 ? constants[~b] : stack[base + b]);
            pc += INSTRUCTION_SIZE;
            continue;
          }

          case Op.GetIndex: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const object = b < 0 ? constants[~b] : stack[base + b];
            const key = c < 0 ? constants[~c] : stack[base + c];
            let value: LuaValue;
            if (object instanceof LuaTable) {
              value = object.get(key);
              if (value === undefined && object.metatable !== undefined) {
                frame.pc = pc;
                value = this.index(object, key);
              }
            } else {
              frame.pc = pc;
              value = this.index(object, key);
            }
            stack[base + code[pc + 1]] = value;
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.SetIndex: {
            const a = code[pc + 1];
            const b = code[pc + 2];
            const c = code[pc + 3];
            const object = a < 0 ? constants[~a] : stack[base + a];
            const key = b < 0 ? constants[~b] : stack[base + b];
            const value = c < 0 ? constants[~c] : stack[base + c];
            if (
              object instanceof LuaTable &&
              object.metatable === undefined &&
              !object.readonly &&
              key !== undefined &&
              key === key
            ) {
              object.set(key, value);
            } else {
              frame.pc = pc;
              this.setIndex(object, key, value);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Self: {
            const a = base + code[pc + 1];
            const object = stack[base + code[pc + 2]];
            frame.pc = pc;
            stack[a + 1] = object;
            stack[a] = this.index(object, constants[~code[pc + 3]]);
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.NewTable:
            stack[base + code[pc + 1]] = new LuaTable(code[pc + 2], code[pc + 3]);
            pc += INSTRUCTION_SIZE;
            continue;
          case Op.SetList: {
            const a = base + code[pc + 1];
            const count = code[pc + 2] === 0 ? thread.top - a - 1 : code[pc + 2];
            const offset = code[pc + 3];
            const table = stack[a] as LuaTable;
            table.reserveArray(offset + count);
            for (let i = count; i > 0; i--) table.set(offset + i, stack[a + i]);
            pc += INSTRUCTION_SIZE;
            continue;
          }

          case Op.Add: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            if (typeof x === 'number' && typeof y === 'number') {
              stack[base + code[pc + 1]] = x + y;
            } else {
              frame.pc = pc;
              stack[base + code[pc + 1]] = this.arithmetic(Op.Add, x, y);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Subtract: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            if (typeof x === 'number' && typeof y === 'number') {
              stack[base + code[pc + 1]] = x - y;
            } else {
              frame.pc = pc;
              stack[base + code[pc + 1]] = this.arithmetic(Op.Subtract, x, y);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Multiply: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            if (typeof x === 'number' && typeof y === 'number') {
              stack[base + code[pc + 1]] = x * y;
            } else {
              frame.pc = pc;
              stack[base + code[pc + 1]] = this.arithmetic(Op.Multiply, x, y);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Divide:
          case Op.Modulo:
          case Op.Power: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            const op = code[pc] as Op.Divide | Op.Modulo | Op.Power;
            if (typeof x === 'number' && typeof y === 'number') {
              stack[base + code[pc + 1]] = op === Op.Divide ? x / y : op === Op.Modulo ? x - Math.floor(x / y) * y : x ** y;
            } else {
              frame.pc = pc;
              stack[base + code[pc + 1]] = this.arithmetic(op, x, y);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Negate: {
            const b = code[pc + 2];
            const x = b < 0 ? constants[~b] : stack[base + b];
            if (typeof x === 'number') {
              stack[base + code[pc + 1]] = -x;
            } else {
              frame.pc = pc;
              stack[base + code[pc + 1]] = this.arithmetic(Op.Negate, x, x);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Not: {
            const b = code[pc + 2];
            const x = b < 0 ? constants[~b] : stack[base + b];
            stack[base + code[pc + 1]] = x === undefined || x === false;
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Length: {
            const b = code[pc + 2];
            const x = b < 0 ? constants[~b] : stack[base + b];
            if (x instanceof LuaTable) {
              stack[base + code[pc + 1]] = x.length();
            } else {
              frame.pc = pc;
              stack[base + code[pc + 1]] = this.length(x);
            }
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Concat: {
            const first = base + code[pc + 2];
            frame.pc = pc;
            stack[base + code[pc + 1]] = this.concatRange(stack, first, code[pc + 3]);
            pc += INSTRUCTION_SIZE;
            continue;
          }

          case Op.Jump:
            pc = code[pc + 1];
            continue;
          case Op.Loop:
            if (--this.budget <= 0) {
              frame.pc = pc;
              this.interrupt();
            }
            pc = code[pc + 1];
            continue;
          case Op.JumpIfTrue: {
            const x = stack[base + code[pc + 2]];
            pc = x !== undefined && x !== false ? code[pc + 1] : pc + INSTRUCTION_SIZE;
            continue;
          }
          case Op.JumpIfFalse: {
            const x = stack[base + code[pc + 2]];
            pc = x === undefined || x === false ? code[pc + 1] : pc + INSTRUCTION_SIZE;
            continue;
          }
          case Op.JumpIfEqual:
          case Op.JumpIfNotEqual: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            let equal = x === y;
            if (!equal && typeof x === 'object' && typeof y === 'object') {
              frame.pc = pc;
              equal = this.equals(x, y);
            }
            pc = equal === (code[pc] === Op.JumpIfEqual) ? code[pc + 1] : pc + INSTRUCTION_SIZE;
            continue;
          }
          case Op.JumpIfLess:
          case Op.JumpIfNotLess: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            let less: boolean;
            if (typeof x === 'number' && typeof y === 'number') {
              less = x < y;
            } else {
              frame.pc = pc;
              less = this.lessThan(x, y);
            }
            pc = less === (code[pc] === Op.JumpIfLess) ? code[pc + 1] : pc + INSTRUCTION_SIZE;
            continue;
          }
          case Op.JumpIfLessEqual:
          case Op.JumpIfNotLessEqual: {
            const b = code[pc + 2];
            const c = code[pc + 3];
            const x = b < 0 ? constants[~b] : stack[base + b];
            const y = c < 0 ? constants[~c] : stack[base + c];
            let lessEqual: boolean;
            if (typeof x === 'number' && typeof y === 'number') {
              lessEqual = x <= y;
            } else {
              frame.pc = pc;
              lessEqual = this.lessEqual(x, y);
            }
            pc = lessEqual === (code[pc] === Op.JumpIfLessEqual) ? code[pc + 1] : pc + INSTRUCTION_SIZE;
            continue;
          }

          case Op.Call: {
            const a = base + code[pc + 1];
            const b = code[pc + 2];
            let count = b === 0 ? thread.top - a - 1 : b - 1;
            frame.pc = pc;
            if (--this.budget <= 0) this.interrupt();
            let callee = stack[a];
            if (!(callee instanceof LuaFunction)) {
              callee = this.insertCallHandler(thread, a, count);
              count++;
            }
            if (callee instanceof LuaClosure) {
              this.pushFrame(thread, callee, a + 1, count, code[pc + 3] - 1);
              continue enterFrame;
            }
            const args = stack.slice(a + 1, a + 1 + count);
            if (callee === this.yieldFunction && isYieldable(thread, entryDepth)) return suspend(thread, args);
            storeResults(thread, a, this.invokeHost(callee as HostFunction, args), code[pc + 3] - 1);
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.TailCall: {
            const a = base + code[pc + 1];
            const b = code[pc + 2];
            let count = b === 0 ? thread.top - a - 1 : b - 1;
            frame.pc = pc;
            if (--this.budget <= 0) this.interrupt();
            let callee = stack[a];
            if (!(callee instanceof LuaFunction)) {
              callee = this.insertCallHandler(thread, a, count);
              count++;
            }
            if (callee instanceof LuaClosure) {
              // Slide the call down over this frame, which it replaces.
              for (let i = 0; i <= count; i++) stack[base - 1 + i] = stack[a + i];
              frame.tailCalls++;
              this.bindFrame(thread, frame, callee, base, count);
              continue enterFrame;
            }
            // A host function has no frame. Leave its results for the Return that follows.
            const args = stack.slice(a + 1, a + 1 + count);
            if (callee === this.yieldFunction && isYieldable(thread, entryDepth)) return suspend(thread, args);
            storeResults(thread, a, this.invokeHost(callee as HostFunction, args), -1);
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Return: {
            const a = base + code[pc + 1];
            const b = code[pc + 2];
            const count = b === 0 ? thread.top - a : b - 1;
            thread.depth--;
            if (frame.isEntry) return stack.slice(a, a + count);
            const target = base - 1;
            const { wanted } = frame;
            if (wanted === 1) {
              stack[target] = count > 0 ? stack[a] : undefined;
            } else {
              const kept = wanted < 0 || count < wanted ? count : wanted;
              for (let i = 0; i < kept; i++) stack[target + i] = stack[a + i];
              for (let i = kept; i < wanted; i++) stack[target + i] = undefined;
              if (wanted < 0) thread.top = target + count;
            }
            frames[thread.depth - 1].pc += INSTRUCTION_SIZE;
            continue enterFrame;
          }

          case Op.ForPrepare: {
            const a = base + code[pc + 1];
            frame.pc = pc;
            const start = this.loopNumber(stack[a], 'initial value');
            stack[a + 1] = this.loopNumber(stack[a + 1], 'limit');
            const step = this.loopNumber(stack[a + 2], 'step');
            stack[a + 2] = step;
            stack[a] = start - step;
            pc = code[pc + 2];
            continue;
          }
          case Op.ForLoop: {
            const a = base + code[pc + 1];
            const step = stack[a + 2] as number;
            const next = (stack[a] as number) + step;
            const limit = stack[a + 1] as number;
            if (step > 0 ? next <= limit : limit <= next) {
              if (--this.budget <= 0) {
                frame.pc = pc;
                this.interrupt();
              }
              stack[a] = next;
              stack[a + 3] = next;
              pc = code[pc + 2];
            } else {
              pc += INSTRUCTION_SIZE;
            }
            continue;
          }
          case Op.ForCall: {
            const a = base + code[pc + 1];
            const count = code[pc + 3];
            frame.pc = pc;
            if (--this.budget <= 0) this.interrupt();
            const iterator = stack[a];
            const state = stack[a + 1];
            const control = stack[a + 2];

            let key: LuaValue;
            let value: LuaValue;
            let from: number | undefined;
            if (
              iterator === this.nextFunction &&
              state instanceof LuaTable &&
              (from = state.positionOf(control)) !== undefined
            ) {
              const position = state.advance(from);
              if (position >= 0) {
                key = state.keyAt(position);
                value = state.valueAt(position);
              }
            } else if (
              iterator === this.ipairsIterator &&
              state instanceof LuaTable &&
              typeof control === 'number'
            ) {
              value = state.get(control + 1);
              if (value !== undefined) key = control + 1;
            } else {
              const results = this.call(iterator, [state, control]);
              key = results[0];
              value = results[1];
              for (let i = 2; i < count; i++) stack[a + 3 + i] = results[i];
            }
            if (key === undefined) {
              pc += INSTRUCTION_SIZE;
              continue;
            }
            stack[a + 2] = key;
            stack[a + 3] = key;
            if (count > 1) stack[a + 4] = value;
            pc = code[pc + 2];
            continue;
          }

          case Op.Closure: {
            const child = proto.protos[code[pc + 2]];
            const captured = new Array<Box>(child.upvalues.length);
            for (let i = 0; i < captured.length; i++) {
              const { fromRegister, index } = child.upvalues[i];
              captured[i] = fromRegister ? (stack[base + index] as unknown as Box) : upvalues[index];
            }
            stack[base + code[pc + 1]] = new LuaClosure(child, captured, closure.env);
            pc += INSTRUCTION_SIZE;
            continue;
          }
          case Op.Vararg:
            storeResults(thread, base + code[pc + 1], frame.varargs, code[pc + 2] - 1);
            pc += INSTRUCTION_SIZE;
            continue;
          case Op.PackVarargs: {
            const table = LuaTable.fromArray(frame.varargs);
            table.set('n', frame.varargs.length);
            stack[base + code[pc + 1]] = table;
            pc += INSTRUCTION_SIZE;
            continue;
          }
        }
      }
    }
  }

  /** A library function costs what its arguments weigh. One call on a huge string is not one step. */
  private invokeHost(callee: HostFunction, args: LuaValue[]): LuaValue[] {
    let weight = 0;
    for (const arg of args) {
      if (typeof arg === 'string') weight += arg.length >> 6;
      else if (arg instanceof LuaTable) weight += arg.length() >> 3;
    }
    if (weight > 0) this.spend(weight);
    this.activeHosts = 1;
    const results = callee.invoke(args);
    this.activeHosts = 0;
    return results;
  }

  /** Makes `object(...)` call its `__call` handler, with the object as an extra first argument. */
  private insertCallHandler(thread: LuaThread, at: number, count: number): LuaFunction {
    const { stack } = thread;
    const object = stack[at] as LuaValue;
    const handler = this.metamethod(object, '__call');
    if (!(handler instanceof LuaFunction)) throw this.typeError(object, 'call', 0);
    growStack(thread, at + count + 2);
    for (let i = at + count; i >= at; i--) stack[i + 1] = stack[i];
    stack[at] = handler;
    return handler;
  }

  private loopNumber(value: LuaValue, what: string): number {
    const number = toNumber(value);
    if (number === undefined) throw this.runtimeError(`'for' ${what} must be a number`);
    return number;
  }

  /** Counts work done outside the bytecode, so that it cannot dodge the interrupt. */
  spend(steps: number): void {
    this.budget -= steps;
    if (this.budget <= 0) this.interrupt();
  }

  private interrupt(): void {
    this.budget = this.onInterrupt ? this.interruptInterval : IDLE_BUDGET;
    this.onInterrupt?.();
  }

  // Operations with metamethods

  metatableOf(value: LuaValue): LuaTable | undefined {
    if (value instanceof LuaTable || value instanceof LuaUserdata) return value.metatable;
    return typeof value === 'string' ? this.stringMetatable : undefined;
  }

  metamethod(value: LuaValue, event: string): LuaValue {
    return this.metatableOf(value)?.get(event);
  }

  /** `object[key]` */
  index(object: LuaValue, key: LuaValue): LuaValue {
    let current = object;
    for (let i = 0; i < MAX_METATABLE_CHAIN; i++) {
      let handler: LuaValue;
      if (current instanceof LuaTable) {
        const value = current.get(key);
        if (value !== undefined) return value;
        handler = current.metatable?.get('__index');
        if (handler === undefined) return undefined;
      } else {
        handler = this.metamethod(current, '__index');
        if (handler === undefined) throw this.typeError(current, 'index', i === 0 ? 0 : undefined);
      }
      if (handler instanceof LuaFunction) return this.call(handler, [current, key])[0];
      current = handler;
    }
    throw this.runtimeError('loop in gettable');
  }

  /** `object[key] = value` */
  setIndex(object: LuaValue, key: LuaValue, value: LuaValue): void {
    let current = object;
    for (let i = 0; i < MAX_METATABLE_CHAIN; i++) {
      let handler: LuaValue;
      if (current instanceof LuaTable) {
        handler = current.metatable?.get('__newindex');
        if (handler === undefined || current.get(key) !== undefined) {
          this.rawSet(current, key, value);
          return;
        }
      } else {
        handler = this.metamethod(current, '__newindex');
        if (handler === undefined) throw this.typeError(current, 'index', i === 0 ? 0 : undefined);
      }
      if (handler instanceof LuaFunction) {
        this.call(handler, [current, key, value]);
        return;
      }
      current = handler;
    }
    throw this.runtimeError('loop in settable');
  }

  /** Stores without metamethods, but with the checks that every write is subject to. */
  rawSet(table: LuaTable, key: LuaValue, value: LuaValue): void {
    if (key === undefined) throw this.runtimeError('table index is nil');
    if (key !== key) throw this.runtimeError('table index is NaN');
    this.checkWritable(table);
    table.set(key, value);
  }

  checkWritable(table: LuaTable): void {
    if (table.readonly) throw this.runtimeError('Attempt to modify a readonly table');
  }

  private arithmetic(op: ArithmeticOp, left: LuaValue, right: LuaValue): LuaValue {
    const x = toNumber(left);
    const y = toNumber(right);
    if (x !== undefined && y !== undefined) {
      switch (op) {
        case Op.Add:
          return x + y;
        case Op.Subtract:
          return x - y;
        case Op.Multiply:
          return x * y;
        case Op.Divide:
          return x / y;
        case Op.Modulo:
          return x - Math.floor(x / y) * y;
        case Op.Power:
          return x ** y;
        case Op.Negate:
          return -x;
      }
    }
    const event = ARITHMETIC_EVENTS[op];
    const handler = this.metamethod(left, event) ?? this.metamethod(right, event);
    if (handler !== undefined) return this.call(handler, [left, right])[0];
    throw x === undefined
      ? this.typeError(left, 'perform arithmetic on', 0)
      : this.typeError(right, 'perform arithmetic on', 1);
  }

  private length(value: LuaValue): LuaValue {
    if (typeof value === 'string') return value.length;
    const handler = this.metamethod(value, '__len');
    if (handler !== undefined) return this.call(handler, [value])[0];
    throw this.typeError(value, 'get length of', 0);
  }

  /** Concatenation is right associative, so the values are joined from the end. */
  private concatRange(stack: LuaValue[], first: number, count: number): LuaValue {
    let result = stack[first + count - 1];
    for (let i = count - 2; i >= 0; i--) {
      const left = stack[first + i];
      if (isStringLike(left) && isStringLike(result)) {
        result = toText(left) + toText(result);
        if (result.length > MAX_STRING_LENGTH) throw new LuaError('not enough memory');
        continue;
      }
      const handler = this.metamethod(left, '__concat') ?? this.metamethod(result, '__concat');
      if (handler !== undefined) result = this.call(handler, [left, result])[0];
      else if (!isStringLike(left)) throw this.typeError(left, 'concatenate', i);
      else throw this.typeError(result, 'concatenate', i === count - 2 ? i + 1 : undefined);
    }
    return result;
  }

  equals(left: LuaValue, right: LuaValue): boolean {
    if (left === right) return true;
    const comparable =
      (left instanceof LuaTable && right instanceof LuaTable) ||
      (left instanceof LuaUserdata && right instanceof LuaUserdata);
    if (!comparable) return false;
    const handler = this.metamethod(left, '__eq');
    if (handler === undefined || handler !== this.metamethod(right, '__eq')) return false;
    return isTruthy(this.call(handler, [left, right])[0]);
  }

  lessThan(left: LuaValue, right: LuaValue): boolean {
    if (typeof left === 'number' && typeof right === 'number') return left < right;
    if (typeof left === 'string' && typeof right === 'string') return left < right;
    const result = this.compareWith('__lt', left, right);
    if (result === undefined) throw this.comparisonError(left, right);
    return result;
  }

  lessEqual(left: LuaValue, right: LuaValue): boolean {
    if (typeof left === 'number' && typeof right === 'number') return left <= right;
    if (typeof left === 'string' && typeof right === 'string') return left <= right;
    const result = this.compareWith('__le', left, right);
    if (result !== undefined) return result;
    // Without __le, `a <= b` is taken to mean `not (b < a)`.
    const greater = this.compareWith('__lt', right, left);
    if (greater === undefined) throw this.comparisonError(left, right);
    return !greater;
  }

  /** Both operands have to agree on the handler, unlike in arithmetic. */
  private compareWith(event: string, left: LuaValue, right: LuaValue): boolean | undefined {
    if (typeName(left) !== typeName(right)) return undefined;
    const handler = this.metamethod(left, event);
    if (handler === undefined || handler !== this.metamethod(right, event)) return undefined;
    return isTruthy(this.call(handler, [left, right])[0]);
  }

  // Errors

  /** An error in the operation being executed, positioned like luaG_runerror does it. */
  runtimeError(message: string): LuaError {
    // C only adds a position when the active function is a Lua function.
    return this.activeHosts > 0 ? this.stamp(new LuaError(message)) : this.positioned(message, this.topFrame());
  }

  /** `slot` says which operand of the current instruction the value was, to look up its name. */
  private typeError(value: LuaValue, action: string, slot?: number): LuaError {
    const name = slot === undefined || this.activeHosts > 0 ? undefined : this.operandName(slot);
    const subject = name === undefined ? `a ${typeName(value)} value` : `${name.kind} '${name.name}' (a ${typeName(value)} value)`;
    return this.runtimeError(`attempt to ${action} ${subject}`);
  }

  private comparisonError(left: LuaValue, right: LuaValue): LuaError {
    const [a, b] = [typeName(left), typeName(right)];
    return this.runtimeError(a === b ? `attempt to compare two ${a} values` : `attempt to compare ${a} with ${b}`);
  }

  /**
   * Turns whatever was thrown into the exception that should keep unwinding. Has to run
   * while the frames that were active at the time are still there.
   */
  private toLuaError(error: unknown): unknown {
    if (error instanceof LuaError) return this.stamp(error);
    if (error instanceof ArgumentError) {
      return this.positioned(this.describeArgumentError(error), this.frameAtLevel(1));
    }
    if (error instanceof RaisedError) return this.positioned(error.message, this.frameAtLevel(error.level));
    if (isStackOverflow(error)) return this.positioned('stack overflow', this.topFrame());
    // V8 refuses to build strings beyond half a gigabyte.
    if (error instanceof RangeError && error.message === 'Invalid string length') return new LuaError('not enough memory');
    return error;
  }

  private describeArgumentError(error: ArgumentError): string {
    let { position } = error;
    let name = '?';
    const frame = this.topFrame();
    // The name comes from how the calling instruction refers to the function, so there is
    // none when another host function made the call.
    if (this.activeHosts === 1 && frame !== undefined) {
      const op = frame.closure.proto.code[frame.pc];
      const operand = op === Op.Call || op === Op.TailCall ? this.operandName(0) : undefined;
      if (operand !== undefined) name = operand.name;
      if (operand?.kind === 'method') {
        position--;
        if (position === 0) return `calling '${name}' on bad self (${error.detail})`;
      }
    }
    return `bad argument #${position} to '${name}' (${error.detail})`;
  }

  private operandName(slot: number): OperandName | undefined {
    const frame = this.topFrame();
    return frame?.closure.proto.names.get(frame.pc)?.[slot];
  }

  private positioned(message: string, frame: Frame | undefined): LuaError {
    if (frame === undefined) return this.stamp(new LuaError(message));
    return this.stamp(new LuaError(`${frame.closure.proto.chunk}:${lineOf(frame)}: ${message}`));
  }

  /** Notes where the error happened, for hosts that report it separately from the message. */
  private stamp(error: LuaError): LuaError {
    const frame = this.topFrame();
    if (error.line === undefined && frame !== undefined) {
      error.line = lineOf(frame);
      error.source = frame.closure.proto.chunk;
    }
    return error;
  }

  private topFrame(): Frame | undefined {
    return this.thread.frames[this.thread.depth - 1];
  }

  /**
   * The Lua function at a call level, where 1 is whoever called the running host function.
   * Undefined if that level is a host function, was lost to a tail call, or does not exist.
   */
  frameAtLevel(level: number): Frame | undefined {
    let remaining = level - Math.max(this.activeHosts - 1, 0);
    for (let i = this.thread.depth - 1; i >= 0 && remaining > 0; i--) {
      const frame = this.thread.frames[i];
      if (remaining === 1) return frame;
      remaining -= 1 + frame.tailCalls + (frame.isEntry ? frame.hostsBelow : 0);
    }
    return undefined;
  }

  /** Whether the level exists at all, counting host functions and tail calls. */
  hasLevel(level: number): boolean {
    let depth = Math.max(this.activeHosts - 1, 0);
    for (let i = 0; i < this.thread.depth; i++) {
      const frame = this.thread.frames[i];
      depth += 1 + frame.tailCalls + (frame.isEntry ? frame.hostsBelow : 0);
    }
    return level <= depth;
  }
}

function lineOf(frame: Frame): number {
  return frame.closure.proto.lines[frame.pc / INSTRUCTION_SIZE];
}

/** The stack only ever grows, and stays free of holes so that V8 keeps it a fast array. */
function growStack(thread: LuaThread, size: number): void {
  const { stack } = thread;
  while (stack.length < size) stack.push(undefined);
}

/** Writes call results or varargs to registers, padding with nil. `wanted` -1 keeps them all. */
function storeResults(thread: LuaThread, target: number, values: LuaValue[], wanted: number): void {
  const { stack } = thread;
  if (wanted < 0) {
    growStack(thread, target + values.length);
    for (let i = 0; i < values.length; i++) stack[target + i] = values[i];
    thread.top = target + values.length;
  } else {
    for (let i = 0; i < wanted; i++) stack[target + i] = i < values.length ? values[i] : undefined;
  }
}

/** Only the outermost activation of a coroutine can stop; a nested one has host code above it. */
function isYieldable(thread: LuaThread, entryDepth: number): boolean {
  return entryDepth === 1 && thread.body !== undefined;
}

function suspend(thread: LuaThread, values: LuaValue[]): LuaValue[] {
  thread.status = 'suspended';
  return values;
}

function isStackOverflow(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // V8 and JavaScriptCore throw a RangeError, Firefox an InternalError.
  return (error instanceof RangeError && /call stack/i.test(error.message)) || error.name === 'InternalError';
}

export function isTruthy(value: LuaValue): boolean {
  return value !== undefined && value !== false;
}

export function isStringLike(value: LuaValue): value is string | number {
  return typeof value === 'string' || typeof value === 'number';
}

export function toText(value: string | number): string {
  return typeof value === 'string' ? value : formatNumber(value);
}

/** Numbers and numeric strings convert; anything else gives undefined. */
export function toNumber(value: LuaValue): number | undefined {
  if (typeof value === 'number') return value;
  return typeof value === 'string' ? parseNumber(value) : undefined;
}
