import type {
  AssignmentTarget,
  Block,
  CallExpression,
  Expression,
  FunctionBody,
  LocalVariable,
  Statement,
  TableExpression
} from './ast.js';
import { INSTRUCTION_SIZE, type FunctionProto, type OperandName } from './bytecode.js';
import { Op } from './interpreter.js';
import type { LuaValue } from './value.js';

/** Positional table fields are stored in batches of this size, like LFIELDS_PER_FLUSH. */
const FIELDS_PER_BATCH = 50;

/** Passed as a value count to mean "however many there turn out to be". */
const OPEN = -1;

const BINARY_OPS = {
  '+': Op.Add,
  '-': Op.Subtract,
  '*': Op.Multiply,
  '/': Op.Divide,
  '%': Op.Modulo,
  '^': Op.Power
} as const;

/** Offsets of jump instructions still waiting to learn their target. */
type JumpList = number[];

/** An assignment target whose subexpressions have been evaluated. */
type PreparedTarget =
  | { kind: 'index'; object: number; key: number; name: OperandName | undefined }
  | Exclude<AssignmentTarget, { kind: 'index' }>;

export function compileFunction(body: FunctionBody, chunk: string): FunctionProto {
  return new FunctionCompiler(body, chunk).compile();
}

/**
 * Emits register bytecode for one function.
 *
 * Registers are allocated like a stack: locals at the bottom, temporaries above them.
 * An operand is an integer that names a register, or a constant when it is negative
 * (`~index`), so most instructions can use constants without loading them first.
 */
class FunctionCompiler {
  private readonly code: number[] = [];
  private readonly lines: number[] = [];
  private readonly constants: LuaValue[] = [];
  private readonly constantIndex = new Map<LuaValue, number>();
  private readonly protos: FunctionProto[] = [];
  private readonly names = new Map<number, (OperandName | undefined)[]>();
  /** One list of pending `break` jumps per enclosing loop. */
  private readonly breaks: JumpList[] = [];
  private nextRegister = 0;
  private registerCount = 0;

  constructor(private readonly body: FunctionBody, private readonly chunk: string) {}

  compile(): FunctionProto {
    const { body } = this;
    for (const parameter of body.parameters) this.bindLocal(parameter, this.allocate(), body.line);
    if (body.legacyArg) {
      const register = this.allocate();
      this.emit(body.needsLegacyArg ? Op.PackVarargs : Op.LoadNil, register, 1, 0, body.line);
      this.bindLocal(body.legacyArg, register, body.line);
    }
    this.block(body.body);
    this.emit(Op.Return, 0, 1, 0, body.endLine);
    return {
      code: Int32Array.from(this.code),
      constants: this.constants,
      protos: this.protos,
      upvalues: body.upvalues.map((source) =>
        source.from === 'local'
          ? { fromRegister: true, index: source.variable.register }
          : { fromRegister: false, index: source.index }
      ),
      parameterCount: body.parameters.length,
      isVararg: body.isVararg,
      registerCount: this.registerCount,
      lines: Int32Array.from(this.lines),
      names: this.names,
      chunk: this.chunk
    };
  }

  // Emission

  private emit(op: Op, a: number, b: number, c: number, line: number): number {
    this.lines.push(line);
    return this.code.push(op, a, b, c) - INSTRUCTION_SIZE;
  }

  /** Records what the source calls the operands of the instruction at `at`. */
  private nameOperands(at: number, ...names: (OperandName | undefined)[]): void {
    if (names.some((name) => name !== undefined)) this.names.set(at, names);
  }

  private patch(jumps: JumpList, target = this.code.length): void {
    for (const at of jumps) this.code[at + 1] = target;
  }

  private constant(value: LuaValue): number {
    // A Map does not tell 0 from -0, so whichever comes first in a function wins. Lua 5.1
    // keys its constants the same way and has the same quirk.
    let index = this.constantIndex.get(value);
    if (index === undefined) {
      index = this.constants.push(value) - 1;
      this.constantIndex.set(value, index);
    }
    return ~index;
  }

  private allocate(count = 1): number {
    const first = this.nextRegister;
    this.nextRegister += count;
    if (this.nextRegister > this.registerCount) this.registerCount = this.nextRegister;
    return first;
  }

  /** Runs `emitCode` and releases the registers it allocated. */
  private scoped<T>(emitCode: () => T): T {
    const mark = this.nextRegister;
    const result = emitCode();
    this.nextRegister = mark;
    return result;
  }

  /** Brings a local into scope. Its initial value is already in `register`. */
  private bindLocal(variable: LocalVariable, register: number, line: number): void {
    variable.register = register;
    if (variable.captured) this.emit(Op.NewBox, register, 0, 0, line);
  }

  // Statements

  private block(statements: Block): void {
    this.scoped(() => {
      for (const statement of statements) this.statement(statement);
    });
  }

  private statement(statement: Statement): void {
    switch (statement.kind) {
      case 'local': {
        const first = this.nextRegister;
        this.expressionList(statement.values, statement.variables.length, statement.line);
        statement.variables.forEach((variable, i) => this.bindLocal(variable, first + i, statement.line));
        return;
      }
      case 'localFunction': {
        const register = this.allocate();
        const { variable, line } = statement;
        if (variable.captured) {
          this.emit(Op.LoadNil, register, 1, 0, line);
          this.bindLocal(variable, register, line);
          this.scoped(() => {
            const closure = this.allocate();
            this.closure(statement.body, closure, line);
            this.emit(Op.SetBox, register, closure, 0, line);
          });
        } else {
          this.bindLocal(variable, register, line);
          this.closure(statement.body, register, line);
        }
        return;
      }
      case 'assign':
        this.scoped(() => this.assignment(statement.targets, statement.values, statement.line));
        return;
      case 'call':
        this.scoped(() => this.call(statement.call, 0));
        return;
      case 'do':
        this.block(statement.body);
        return;
      case 'while': {
        const start = this.code.length;
        const exit: JumpList = [];
        this.jumpIf(statement.condition, false, exit);
        this.loopBody(exit, () => this.block(statement.body));
        this.emit(Op.Loop, start, 0, 0, statement.line);
        this.patch(exit);
        return;
      }
      case 'repeat': {
        const start = this.code.length;
        const exit: JumpList = [];
        this.scoped(() => {
          this.loopBody(exit, () => statement.body.forEach((inner) => this.statement(inner)));
          this.jumpIf(statement.condition, true, exit);
        });
        // The way back is always a Loop instruction, because that is where scripts that
        // never finish get interrupted.
        this.emit(Op.Loop, start, 0, 0, statement.line);
        this.patch(exit);
        return;
      }
      case 'if': {
        const done: JumpList = [];
        statement.clauses.forEach(({ condition, body }, i) => {
          const skip: JumpList = [];
          this.jumpIf(condition, false, skip);
          this.block(body);
          const isLast = i === statement.clauses.length - 1 && statement.otherwise === undefined;
          if (!isLast) done.push(this.emit(Op.Jump, 0, 0, 0, statement.line));
          this.patch(skip);
        });
        if (statement.otherwise) this.block(statement.otherwise);
        this.patch(done);
        return;
      }
      case 'numericFor':
        this.scoped(() => this.numericFor(statement));
        return;
      case 'genericFor':
        this.scoped(() => this.genericFor(statement));
        return;
      case 'return':
        this.scoped(() => this.returnStatement(statement.values, statement.line));
        return;
      case 'break':
        this.breaks[this.breaks.length - 1].push(this.emit(Op.Jump, 0, 0, 0, statement.line));
        return;
    }
  }

  private loopBody(exit: JumpList, emitBody: () => void): void {
    this.breaks.push(exit);
    emitBody();
    this.breaks.pop();
  }

  /** Registers: counter, limit, step, then the variable the body sees. */
  private numericFor(statement: Extract<Statement, { kind: 'numericFor' }>): void {
    const { line, doLine } = statement;
    const counter = this.nextRegister;
    this.toNextRegister(statement.start);
    this.toNextRegister(statement.limit);
    if (statement.step) this.toNextRegister(statement.step);
    else this.emit(Op.Move, this.allocate(), this.constant(1), 0, doLine);
    const variable = this.allocate();

    const prepare = this.emit(Op.ForPrepare, counter, 0, 0, doLine);
    const start = this.code.length;
    const exit: JumpList = [];
    this.loopBody(exit, () =>
      this.scoped(() => {
        this.bindLocal(statement.variable, variable, line);
        this.block(statement.body);
      })
    );
    this.code[prepare + 2] = this.code.length;
    this.emit(Op.ForLoop, counter, start, 0, line);
    this.patch(exit);
  }

  /** Registers: iterator function, state, control value, then the visible variables. */
  private genericFor(statement: Extract<Statement, { kind: 'genericFor' }>): void {
    const { line, variables } = statement;
    const iterator = this.nextRegister;
    this.expressionList(statement.iterator, 3, line);
    const first = this.allocate(variables.length);

    const enter = this.emit(Op.Jump, 0, 0, 0, line);
    const start = this.code.length;
    const exit: JumpList = [];
    this.loopBody(exit, () =>
      this.scoped(() => {
        variables.forEach((variable, i) => this.bindLocal(variable, first + i, line));
        this.block(statement.body);
      })
    );
    this.patch([enter]);
    this.emit(Op.ForCall, iterator, start, variables.length, line);
    this.patch(exit);
  }

  private returnStatement(values: Expression[], line: number): void {
    if (values.length === 1) {
      const [value] = values;
      if (value.kind === 'call') {
        const callee = this.call(value, OPEN, true);
        // Only reached when the callee is a host function, which runs without a frame.
        this.emit(Op.Return, callee, 0, 0, line);
        return;
      }
      if (value.kind !== 'vararg') {
        this.emit(Op.Return, this.toRegister(value), 2, 0, line);
        return;
      }
    }
    const first = this.nextRegister;
    const isOpen = this.openList(values);
    this.emit(Op.Return, first, isOpen ? 0 : values.length + 1, 0, line);
  }

  private assignment(targets: AssignmentTarget[], values: Expression[], line: number): void {
    if (targets.length === 1 && values.length === 1) {
      const [target] = targets;
      const [value] = values;
      if (target.kind === 'local' && !target.variable.captured) {
        this.assignRegister(target.variable.register, value, line);
      } else {
        const prepared = this.prepareTarget(target, false);
        this.store(prepared, this.operand(value), line);
      }
      return;
    }
    // Every subexpression is evaluated before anything is stored. A local used as a table
    // or key must be copied if the same statement also assigns to it: `i, t[i] = i+1, 20`.
    const assignsLocal = targets.some((target) => target.kind === 'local');
    const prepared = targets.map((target) => this.prepareTarget(target, assignsLocal));
    const first = this.nextRegister;
    this.expressionList(values, targets.length, line);
    for (let i = targets.length - 1; i >= 0; i--) this.store(prepared[i], first + i, line);
  }

  private assignRegister(register: number, value: Expression, line: number): void {
    if (value.kind === 'parenthesized') {
      this.assignRegister(register, value.inner, line);
      return;
    }
    // These write their target before they have finished reading their operands, which may
    // include the very variable being assigned.
    if (value.kind === 'and' || value.kind === 'or') {
      this.emit(Op.Move, register, this.toNextRegister(value), 0, line);
    } else {
      this.toTarget(value, register);
    }
  }

  private prepareTarget(target: AssignmentTarget, copyLocals: boolean): PreparedTarget {
    if (target.kind !== 'index') return target;
    const evaluate = (expression: Expression) =>
      copyLocals && expression.kind === 'local' ? this.toNextRegister(expression) : this.operand(expression);
    const object = evaluate(target.object);
    const key = evaluate(target.key);
    return { kind: 'index', object, key, name: describe(target.object) };
  }

  private store(target: PreparedTarget, value: number, line: number): void {
    switch (target.kind) {
      case 'local': {
        const { register, captured } = target.variable;
        this.emit(captured ? Op.SetBox : Op.Move, register, value, 0, line);
        return;
      }
      case 'upvalue':
        this.emit(Op.SetUpvalue, target.index, value, 0, line);
        return;
      case 'global':
        this.emit(Op.SetGlobal, this.constant(target.name), value, 0, line);
        return;
      case 'index':
        this.nameOperands(this.emit(Op.SetIndex, target.object, target.key, value, line), target.name);
    }
  }

  // Expressions

  /** Evaluates into exactly `count` new registers, dropping or padding values as needed. */
  private expressionList(expressions: Expression[], count: number, line: number): void {
    const first = this.nextRegister;
    expressions.forEach((expression, i) => {
      const missing = count - i;
      if (missing <= 0) {
        this.scoped(() => this.toNextRegister(expression));
      } else if (i === expressions.length - 1 && missing > 1 && isMultiValue(expression)) {
        this.multiValue(expression, missing);
        this.nextRegister = first;
        this.allocate(count);
      } else {
        this.toNextRegister(expression);
      }
    });
    const missing = first + count - this.nextRegister;
    if (missing > 0) this.emit(Op.LoadNil, this.allocate(missing), missing, 0, line);
  }

  /**
   * Evaluates into consecutive new registers, keeping every value of a trailing call or
   * `...`. Returns whether the list is open, meaning its length is only known at run time.
   */
  private openList(expressions: Expression[]): boolean {
    const last = expressions[expressions.length - 1];
    const isOpen = last !== undefined && isMultiValue(last);
    const fixed = isOpen ? expressions.slice(0, -1) : expressions;
    for (const expression of fixed) this.toNextRegister(expression);
    if (isOpen) this.multiValue(last, OPEN);
    return isOpen;
  }

  private multiValue(expression: Expression, count: number): void {
    if (expression.kind === 'call') this.call(expression, count);
    else this.emit(Op.Vararg, this.nextRegister, count + 1, 0, expression.line);
  }

  private toNextRegister(expression: Expression): number {
    const register = this.allocate();
    this.toTarget(expression, register);
    return register;
  }

  /** Makes the value available in some register, without copying locals. */
  private toRegister(expression: Expression): number {
    if (expression.kind === 'parenthesized') return this.toRegister(expression.inner);
    if (expression.kind === 'local' && !expression.variable.captured) return expression.variable.register;
    return this.toNextRegister(expression);
  }

  /** Like {@link toRegister}, but constants stay constants. */
  private operand(expression: Expression): number {
    switch (expression.kind) {
      case 'nil':
        return this.constant(undefined);
      case 'true':
      case 'false':
        return this.constant(expression.kind === 'true');
      case 'number':
      case 'string':
        return this.constant(expression.value);
      default:
        return this.toRegister(expression);
    }
  }

  private operandPair(left: Expression, right: Expression): [number, number] {
    // Real Lua refers to a local operand by register, so it sees changes made while the
    // right side runs. A captured local has to be unboxed late to behave the same.
    if (left.kind === 'local' && left.variable.captured) {
      const second = this.operand(right);
      return [this.operand(left), second];
    }
    return [this.operand(left), this.operand(right)];
  }

  /** Evaluates to a single value in `target`, which must not be above any free register. */
  private toTarget(expression: Expression, target: number): void {
    const { line } = expression;
    switch (expression.kind) {
      case 'nil':
        this.emit(Op.LoadNil, target, 1, 0, line);
        return;
      case 'true':
      case 'false':
      case 'number':
      case 'string':
        this.emit(Op.Move, target, this.operand(expression), 0, line);
        return;
      case 'vararg':
        this.emit(Op.Vararg, target, 2, 0, line);
        return;
      case 'local': {
        const { register, captured } = expression.variable;
        if (captured) this.emit(Op.GetBox, target, register, 0, line);
        else if (register !== target) this.emit(Op.Move, target, register, 0, line);
        return;
      }
      case 'upvalue':
        this.emit(Op.GetUpvalue, target, expression.index, 0, line);
        return;
      case 'global':
        this.emit(Op.GetGlobal, target, this.constant(expression.name), 0, line);
        return;
      case 'parenthesized':
        this.toTarget(expression.inner, target);
        return;
      case 'function':
        this.closure(expression.body, target, line);
        return;
      case 'and':
      case 'or': {
        const done: JumpList = [];
        this.toTarget(expression.left, target);
        done.push(this.emit(expression.kind === 'and' ? Op.JumpIfFalse : Op.JumpIfTrue, 0, target, 0, line));
        this.toTarget(expression.right, target);
        this.patch(done);
        return;
      }
      case 'comparison': {
        const isTrue: JumpList = [];
        this.jumpIf(expression, true, isTrue);
        this.emit(Op.LoadBoolean, target, 0, 1, line);
        this.patch(isTrue);
        this.emit(Op.LoadBoolean, target, 1, 0, line);
        return;
      }
      case 'table':
        this.table(expression, target);
        return;
    }

    this.scoped(() => {
      switch (expression.kind) {
        case 'index': {
          const [object, key] = this.operandPair(expression.object, expression.key);
          const at = this.emit(Op.GetIndex, target, object, key, line);
          this.nameOperands(at, describe(expression.object));
          return;
        }
        case 'call':
          this.emit(Op.Move, target, this.call(expression, 1), 0, line);
          return;
        case 'binary': {
          const [left, right] = this.operandPair(expression.left, expression.right);
          const at = this.emit(BINARY_OPS[expression.operator], target, left, right, line);
          this.nameOperands(at, describe(expression.left), describe(expression.right));
          return;
        }
        case 'concat': {
          const first = this.nextRegister;
          for (const part of expression.parts) this.toNextRegister(part);
          const at = this.emit(Op.Concat, target, first, expression.parts.length, line);
          this.nameOperands(at, ...expression.parts.map(describe));
          return;
        }
        case 'not':
          this.emit(Op.Not, target, this.operand(expression.operand), 0, line);
          return;
        case 'negate':
        case 'length': {
          const operand = this.operand(expression.operand);
          const at = this.emit(expression.kind === 'negate' ? Op.Negate : Op.Length, target, operand, 0, line);
          this.nameOperands(at, describe(expression.operand));
        }
      }
    });
  }

  /**
   * Emits a call and returns the register of its first result. That register is where the
   * callee was placed, and may be free again by the time the caller reads it.
   */
  private call(expression: CallExpression, results: number, isTail = false): number {
    return this.scoped(() => {
      const { callee, method, line } = expression;
      const base = this.allocate();
      if (method === undefined) {
        this.toTarget(callee, base);
      } else {
        this.allocate();
        const object = this.toRegister(callee);
        this.nameOperands(this.emit(Op.Self, base, object, this.constant(method), line), describe(callee));
        this.nextRegister = base + 2;
      }
      const isOpen = this.openList(expression.args);
      const argumentCount = this.nextRegister - base - 1;
      const op = isTail ? Op.TailCall : Op.Call;
      const at = this.emit(op, base, isOpen ? 0 : argumentCount + 1, results + 1, line);
      this.nameOperands(at, method === undefined ? describe(callee) : { kind: 'method', name: method });
      if (results > 1) this.allocate(results);
      return base;
    });
  }

  private closure(body: FunctionBody, target: number, line: number): void {
    const index = this.protos.push(compileFunction(body, this.chunk)) - 1;
    this.emit(Op.Closure, target, index, 0, line);
  }

  private table(expression: TableExpression, target: number): void {
    const { fields, line } = expression;
    this.scoped(() => {
      // SetList reads the values from the registers right above the table.
      const table = target === this.nextRegister - 1 ? target : this.allocate();
      const positional = fields.filter((field) => field.key === undefined).length;
      const last = fields[fields.length - 1];
      const isOpen = last !== undefined && last.key === undefined && isMultiValue(last.value);
      this.emit(Op.NewTable, table, isOpen ? positional - 1 : positional, fields.length - positional, line);

      let stored = 0;
      let pending = 0;
      const flush = () => {
        this.emit(Op.SetList, table, pending, stored, line);
        stored += pending;
        pending = 0;
        this.nextRegister = table + 1;
      };
      for (const field of fields) {
        if (pending === FIELDS_PER_BATCH) flush();
        const { key, value } = field;
        if (key !== undefined) {
          this.scoped(() => {
            const keyOperand = this.operand(key);
            this.emit(Op.SetIndex, table, keyOperand, this.operand(value), value.line);
          });
        } else if (field === last && isOpen) {
          this.multiValue(value, OPEN);
          this.emit(Op.SetList, table, 0, stored, line);
          pending = 0;
        } else {
          this.toNextRegister(value);
          pending++;
        }
      }
      if (pending > 0) flush();
      if (table !== target) this.emit(Op.Move, target, table, 0, line);
    });
  }

  /** Jumps if the truth value of the expression equals `sense`, otherwise falls through. */
  private jumpIf(expression: Expression, sense: boolean, jumps: JumpList): void {
    const { kind, line } = expression;
    switch (expression.kind) {
      case 'nil':
      case 'false':
      case 'true':
      case 'number':
      case 'string': {
        const truth = kind !== 'nil' && kind !== 'false';
        if (truth === sense) jumps.push(this.emit(Op.Jump, 0, 0, 0, line));
        return;
      }
      case 'parenthesized':
        this.jumpIf(expression.inner, sense, jumps);
        return;
      case 'not':
        this.jumpIf(expression.operand, !sense, jumps);
        return;
      case 'and':
      case 'or': {
        // `a and b` is false as soon as a is, and true only once both are. `or` mirrors it.
        const shortCircuit = expression.kind === 'or';
        if (sense === shortCircuit) {
          this.jumpIf(expression.left, sense, jumps);
          this.jumpIf(expression.right, sense, jumps);
        } else {
          const skip: JumpList = [];
          this.jumpIf(expression.left, shortCircuit, skip);
          this.jumpIf(expression.right, sense, jumps);
          this.patch(skip);
        }
        return;
      }
      case 'comparison':
        this.scoped(() => {
          let [left, right] = this.operandPair(expression.left, expression.right);
          let { operator } = expression;
          if (operator === '>' || operator === '>=') {
            [left, right] = [right, left];
            operator = operator === '>' ? '<' : '<=';
          }
          // "Not less" is its own opcode rather than a swapped "less or equal", because
          // both are false when an operand is NaN.
          let op: Op;
          if (operator === '<') op = sense ? Op.JumpIfLess : Op.JumpIfNotLess;
          else if (operator === '<=') op = sense ? Op.JumpIfLessEqual : Op.JumpIfNotLessEqual;
          else op = (operator === '==') === sense ? Op.JumpIfEqual : Op.JumpIfNotEqual;
          jumps.push(this.emit(op, 0, left, right, line));
        });
        return;
      default:
        this.scoped(() => {
          const register = this.toRegister(expression);
          jumps.push(this.emit(sense ? Op.JumpIfTrue : Op.JumpIfFalse, 0, register, 0, line));
        });
    }
  }
}

function isMultiValue(expression: Expression): boolean {
  return expression.kind === 'call' || expression.kind === 'vararg';
}

function describe(expression: Expression): OperandName | undefined {
  switch (expression.kind) {
    case 'local':
      return { kind: 'local', name: expression.variable.name };
    case 'upvalue':
    case 'global':
      return { kind: expression.kind, name: expression.name };
    case 'index':
      return { kind: 'field', name: expression.key.kind === 'string' ? expression.key.value : '?' };
    case 'parenthesized':
      return describe(expression.inner);
    default:
      return undefined;
  }
}
