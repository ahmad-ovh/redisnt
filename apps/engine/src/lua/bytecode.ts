import type { LuaValue } from './value.js';

/**
 * Instructions are four consecutive 32-bit integers: opcode, A, B, C. That is roomier
 * than Lua's packed 32-bit format, but it needs no decoding and puts no limit on the
 * number of constants, registers or the length of a jump. The opcodes themselves live
 * next to the loop that executes them, in interpreter.ts.
 */
export const INSTRUCTION_SIZE = 4;

/** What the source calls an operand, for messages like "attempt to index local 'x'". */
export interface OperandName {
  readonly kind: 'local' | 'upvalue' | 'global' | 'field' | 'method';
  readonly name: string;
}

export interface FunctionProto {
  readonly code: Int32Array;
  readonly constants: LuaValue[];
  readonly protos: FunctionProto[];
  /** For each upvalue, whether it is a register or an upvalue of the enclosing function. */
  readonly upvalues: { readonly fromRegister: boolean; readonly index: number }[];
  readonly parameterCount: number;
  readonly isVararg: boolean;
  readonly registerCount: number;
  /** Source line of each instruction. */
  readonly lines: Int32Array;
  /** Operand names by code offset, for the instructions whose operands can be at fault. */
  readonly names: ReadonlyMap<number, readonly (OperandName | undefined)[]>;
  readonly chunk: string;
}
