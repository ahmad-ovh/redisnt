/**
 * The syntax tree. Names are already resolved: the parser decides whether each one is
 * a local, an upvalue or a global, so the compiler never needs a symbol table.
 */

/** A declared local variable. Shared by its declaration and all of its uses. */
export interface LocalVariable {
  readonly name: string;
  /** True once an inner function refers to it, which moves it from a register to a Box. */
  captured: boolean;
  /** Assigned by the compiler when the variable comes into scope. */
  register: number;
}

/** Where a new closure finds one of its upvalues: in the enclosing frame, or one further out. */
export type UpvalueSource =
  | { readonly from: 'local'; readonly variable: LocalVariable }
  | { readonly from: 'upvalue'; readonly index: number };

export interface FunctionBody {
  readonly line: number;
  readonly endLine: number;
  readonly parameters: LocalVariable[];
  readonly isVararg: boolean;
  /** The implicit `arg` table of Lua 5.0, if this function still gets one. */
  readonly legacyArg?: LocalVariable;
  readonly needsLegacyArg: boolean;
  readonly upvalues: UpvalueSource[];
  readonly body: Block;
}

export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '^';
export type ComparisonOperator = '==' | '~=' | '<' | '<=' | '>' | '>=';

/** Lines are those real Lua would report for an error in the node's own operation. */
export type Expression =
  | { readonly kind: 'nil' | 'true' | 'false' | 'vararg'; readonly line: number }
  | { readonly kind: 'number'; readonly value: number; readonly line: number }
  | { readonly kind: 'string'; readonly value: string; readonly line: number }
  | { readonly kind: 'local'; readonly variable: LocalVariable; readonly line: number }
  | { readonly kind: 'upvalue'; readonly index: number; readonly name: string; readonly line: number }
  | { readonly kind: 'global'; readonly name: string; readonly line: number }
  | IndexExpression
  | CallExpression
  | { readonly kind: 'function'; readonly body: FunctionBody; readonly line: number }
  | { readonly kind: 'parenthesized'; readonly inner: Expression; readonly line: number }
  | { readonly kind: 'binary'; readonly operator: BinaryOperator; readonly left: Expression; readonly right: Expression; readonly line: number }
  | { readonly kind: 'comparison'; readonly operator: ComparisonOperator; readonly left: Expression; readonly right: Expression; readonly line: number }
  | { readonly kind: 'concat'; readonly parts: Expression[]; readonly line: number }
  | { readonly kind: 'and' | 'or'; readonly left: Expression; readonly right: Expression; readonly line: number }
  | { readonly kind: 'not' | 'negate' | 'length'; readonly operand: Expression; readonly line: number }
  | TableExpression;

export interface IndexExpression {
  readonly kind: 'index';
  readonly object: Expression;
  readonly key: Expression;
  readonly line: number;
}

export interface CallExpression {
  readonly kind: 'call';
  readonly callee: Expression;
  /** Set for `callee:method(...)`. */
  readonly method?: string;
  readonly args: Expression[];
  readonly line: number;
}

export interface TableExpression {
  readonly kind: 'table';
  /** In source order. Fields without a key are the positional ones. */
  readonly fields: { readonly key?: Expression; readonly value: Expression }[];
  readonly line: number;
}

export type AssignmentTarget = Extract<Expression, { kind: 'local' | 'upvalue' | 'global' | 'index' }>;

export type Block = Statement[];

export type Statement =
  | { readonly kind: 'local'; readonly variables: LocalVariable[]; readonly values: Expression[]; readonly line: number }
  | { readonly kind: 'localFunction'; readonly variable: LocalVariable; readonly body: FunctionBody; readonly line: number }
  | { readonly kind: 'assign'; readonly targets: AssignmentTarget[]; readonly values: Expression[]; readonly line: number }
  | { readonly kind: 'call'; readonly call: CallExpression; readonly line: number }
  | { readonly kind: 'do'; readonly body: Block; readonly line: number }
  | { readonly kind: 'while'; readonly condition: Expression; readonly body: Block; readonly line: number }
  | { readonly kind: 'repeat'; readonly body: Block; readonly condition: Expression; readonly line: number }
  | { readonly kind: 'if'; readonly clauses: { condition: Expression; body: Block }[]; readonly otherwise?: Block; readonly line: number }
  | { readonly kind: 'numericFor'; readonly variable: LocalVariable; readonly start: Expression; readonly limit: Expression; readonly step?: Expression; readonly body: Block; readonly line: number; readonly doLine: number }
  | { readonly kind: 'genericFor'; readonly variables: LocalVariable[]; readonly iterator: Expression[]; readonly body: Block; readonly line: number }
  | { readonly kind: 'return'; readonly values: Expression[]; readonly line: number }
  | { readonly kind: 'break'; readonly line: number };
