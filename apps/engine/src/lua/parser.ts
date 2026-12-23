import type {
  AssignmentTarget,
  BinaryOperator,
  Block,
  CallExpression,
  ComparisonOperator,
  Expression,
  FunctionBody,
  LocalVariable,
  Statement,
  TableExpression,
  UpvalueSource
} from './ast.js';
import { Lexer, type Token, type TokenKind } from './lexer.js';

const MAX_LOCALS = 200;
const MAX_UPVALUES = 60;
/** Nesting allowed for blocks and expressions; keeps recursion here and in the compiler bounded. */
const MAX_NESTING = 200;

/** Left and right binding power. Right-associative operators bind tighter on the left. */
const PRECEDENCE: Record<string, readonly [left: number, right: number]> = {
  or: [1, 1],
  and: [2, 2],
  '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
  '..': [5, 4],
  '+': [6, 6], '-': [6, 6],
  '*': [7, 7], '/': [7, 7], '%': [7, 7],
  '^': [10, 9]
};
const UNARY_PRECEDENCE = 8;

const BLOCK_ENDS = new Set<TokenKind>(['else', 'elseif', 'end', 'until', '<eof>']);

/** Name resolution state of a function whose body is being parsed. */
class FunctionScope {
  /** Visible locals, innermost last. */
  readonly locals: LocalVariable[] = [];
  readonly upvalues: UpvalueSource[] = [];
  private readonly upvalueIndex = new Map<LocalVariable, number>();
  /** How many loops enclose the current statement, to reject a stray `break`. */
  loopDepth = 0;
  usesVararg = false;

  constructor(readonly parent: FunctionScope | undefined, readonly isVararg: boolean, readonly line: number) {}

  find(name: string): LocalVariable | undefined {
    for (let i = this.locals.length - 1; i >= 0; i--) {
      if (this.locals[i].name === name) return this.locals[i];
    }
    return undefined;
  }

  /** Index of the upvalue called `name`, threading it through every function in between. */
  findUpvalue(name: string, onNew: (scope: FunctionScope) => void): number | undefined {
    const found = this.captureFrom(name, onNew);
    return found?.index;
  }

  private captureFrom(
    name: string,
    onNew: (scope: FunctionScope) => void
  ): { variable: LocalVariable; index: number } | undefined {
    const { parent } = this;
    if (parent === undefined) return undefined;
    let variable = parent.find(name);
    let source: UpvalueSource;
    if (variable !== undefined) {
      variable.captured = true;
      source = { from: 'local', variable };
    } else {
      const outer = parent.captureFrom(name, onNew);
      if (outer === undefined) return undefined;
      variable = outer.variable;
      source = { from: 'upvalue', index: outer.index };
    }
    let index = this.upvalueIndex.get(variable);
    if (index === undefined) {
      index = this.upvalues.push(source) - 1;
      this.upvalueIndex.set(variable, index);
      onNew(this);
    }
    return { variable, index };
  }
}

/** Parses a chunk into the body of its main function. */
export function parse(source: string, chunk: string): FunctionBody {
  return new Parser(new Lexer(source, chunk)).parseChunk();
}

class Parser {
  private token: Token;
  private lookahead: Token | undefined;
  /** Line of the last token consumed; errors in code already parsed are reported there. */
  private previousLine = 1;
  private nesting = 0;
  private scope = new FunctionScope(undefined, true, 0);

  constructor(private readonly lexer: Lexer) {
    this.token = lexer.next();
  }

  parseChunk(): FunctionBody {
    const body = this.parseBlock();
    if (this.token.kind !== '<eof>') this.failExpected('<eof>');
    return {
      line: 0,
      endLine: this.previousLine,
      parameters: [],
      isVararg: true,
      needsLegacyArg: false,
      upvalues: [],
      body
    };
  }

  // Token helpers

  private advance(): Token {
    const consumed = this.token;
    this.previousLine = consumed.line;
    this.token = this.lookahead ?? this.lexer.next();
    this.lookahead = undefined;
    return consumed;
  }

  private accept(kind: TokenKind): boolean {
    if (this.token.kind !== kind) return false;
    this.advance();
    return true;
  }

  private fail(message: string): never {
    this.lexer.fail(message, this.token.raw);
  }

  private failExpected(kind: TokenKind): never {
    this.fail(`'${kind}' expected`);
  }

  private expect(kind: TokenKind): Token {
    if (this.token.kind !== kind) this.failExpected(kind);
    return this.advance();
  }

  /** Expects the token that closes `opener`, which was on `line`. */
  private expectMatch(kind: TokenKind, opener: TokenKind, line: number): void {
    if (this.accept(kind)) return;
    if (line === this.token.line) this.failExpected(kind);
    this.fail(`'${kind}' expected (to close '${opener}' at line ${line})`);
  }

  private expectName(): string {
    return this.expect('<name>').text;
  }

  private nested<T>(parse: () => T): T {
    if (++this.nesting > MAX_NESTING) this.lexer.fail('chunk has too many syntax levels');
    const result = parse();
    this.nesting--;
    return result;
  }

  // Scopes

  private newLocal(name: string): LocalVariable {
    return { name, captured: false, register: -1 };
  }

  private declare(...variables: LocalVariable[]): void {
    this.scope.locals.push(...variables);
    if (this.scope.locals.length > MAX_LOCALS) this.failLimit(this.scope, MAX_LOCALS, 'local variables');
  }

  private failLimit(scope: FunctionScope, limit: number, what: string): never {
    const owner = scope.line === 0 ? 'main function' : `function at line ${scope.line}`;
    this.lexer.fail(`${owner} has more than ${limit} ${what}`);
  }

  /** Parses a block whose locals go out of scope at its end. */
  private parseBlock(isLoop = false): Block {
    const visible = this.scope.locals.length;
    if (isLoop) this.scope.loopDepth++;
    const block = this.parseStatements();
    if (isLoop) this.scope.loopDepth--;
    this.scope.locals.length = visible;
    return block;
  }

  private parseStatements(): Block {
    return this.nested(() => {
      const statements: Block = [];
      while (!BLOCK_ENDS.has(this.token.kind)) {
        const statement = this.parseStatement();
        statements.push(statement);
        this.accept(';');
        if (statement.kind === 'return' || statement.kind === 'break') break;
      }
      return statements;
    });
  }

  // Statements

  private parseStatement(): Statement {
    const { kind, line } = this.token;
    switch (kind) {
      case 'if':
        return this.parseIf(line);
      case 'while': {
        this.advance();
        const condition = this.parseExpression();
        this.expect('do');
        const body = this.parseBlock(true);
        this.expectMatch('end', 'while', line);
        return { kind: 'while', condition, body, line };
      }
      case 'do': {
        this.advance();
        const body = this.parseBlock();
        this.expectMatch('end', 'do', line);
        return { kind: 'do', body, line };
      }
      case 'for':
        return this.parseFor(line);
      case 'repeat':
        return this.parseRepeat(line);
      case 'function':
        return this.parseFunctionStatement(line);
      case 'local':
        this.advance();
        return this.accept('function') ? this.parseLocalFunction(line) : this.parseLocal(line);
      case 'return': {
        this.advance();
        const ends = BLOCK_ENDS.has(this.token.kind) || this.token.kind === ';';
        return { kind: 'return', values: ends ? [] : this.parseExpressionList(), line };
      }
      case 'break':
        this.advance();
        if (this.scope.loopDepth === 0) this.fail('no loop to break');
        return { kind: 'break', line };
      default:
        return this.parseExpressionStatement(line);
    }
  }

  private parseIf(line: number): Statement {
    const clauses: { condition: Expression; body: Block }[] = [];
    do {
      this.advance();
      const condition = this.parseExpression();
      this.expect('then');
      clauses.push({ condition, body: this.parseBlock() });
    } while (this.token.kind === 'elseif');
    const otherwise = this.accept('else') ? this.parseBlock() : undefined;
    this.expectMatch('end', 'if', line);
    return { kind: 'if', clauses, otherwise, line };
  }

  private parseRepeat(line: number): Statement {
    this.advance();
    // The condition can see the body's locals, so the scope outlives the statements.
    const visible = this.scope.locals.length;
    this.scope.loopDepth++;
    const body = this.parseStatements();
    this.scope.loopDepth--;
    this.expectMatch('until', 'repeat', line);
    const condition = this.parseExpression();
    this.scope.locals.length = visible;
    return { kind: 'repeat', body, condition, line };
  }

  private parseFor(line: number): Statement {
    this.advance();
    const first = this.newLocal(this.expectName());
    if (this.token.kind === '=') {
      this.advance();
      const start = this.parseExpression();
      this.expect(',');
      const limit = this.parseExpression();
      const step = this.accept(',') ? this.parseExpression() : undefined;
      const doLine = this.token.line;
      const body = this.parseForBody([first], line);
      return { kind: 'numericFor', variable: first, start, limit, step, body, line, doLine };
    }
    if (this.token.kind !== ',' && this.token.kind !== 'in') this.fail("'=' or 'in' expected");
    const variables = [first];
    while (this.accept(',')) variables.push(this.newLocal(this.expectName()));
    this.expect('in');
    const iterator = this.parseExpressionList();
    const body = this.parseForBody(variables, line);
    return { kind: 'genericFor', variables, iterator, body, line };
  }

  private parseForBody(variables: LocalVariable[], line: number): Block {
    this.expect('do');
    const visible = this.scope.locals.length;
    this.declare(...variables);
    const body = this.parseBlock(true);
    this.scope.locals.length = visible;
    this.expectMatch('end', 'for', line);
    return body;
  }

  private parseFunctionStatement(line: number): Statement {
    this.advance();
    let target = this.resolve(this.expectName()) as AssignmentTarget;
    let isMethod = false;
    while (!isMethod && (this.token.kind === '.' || this.token.kind === ':')) {
      isMethod = this.advance().kind === ':';
      const keyLine = this.token.line;
      const key: Expression = { kind: 'string', value: this.expectName(), line: keyLine };
      target = { kind: 'index', object: target, key, line: keyLine };
    }
    const body = this.parseFunctionBody(line, isMethod);
    return { kind: 'assign', targets: [target], values: [{ kind: 'function', body, line }], line };
  }

  private parseLocalFunction(line: number): Statement {
    const variable = this.newLocal(this.expectName());
    // Declared first, so that the function can call itself.
    this.declare(variable);
    return { kind: 'localFunction', variable, body: this.parseFunctionBody(this.token.line, false), line };
  }

  private parseLocal(line: number): Statement {
    const variables: LocalVariable[] = [];
    do {
      variables.push(this.newLocal(this.expectName()));
    } while (this.accept(','));
    const values = this.accept('=') ? this.parseExpressionList() : [];
    this.declare(...variables);
    return { kind: 'local', variables, values, line };
  }

  private parseExpressionStatement(line: number): Statement {
    const first = this.parseSuffixed();
    if (first.kind === 'call') return { kind: 'call', call: first, line };

    const targets: AssignmentTarget[] = [];
    let candidate: Expression = first;
    for (;;) {
      if (!isAssignable(candidate)) this.fail('syntax error');
      targets.push(candidate);
      if (!this.accept(',')) break;
      candidate = this.parseSuffixed();
    }
    this.expect('=');
    const values = this.parseExpressionList();
    return { kind: 'assign', targets, values, line: this.previousLine };
  }

  // Expressions

  private parseExpressionList(): Expression[] {
    const list = [this.parseExpression()];
    while (this.accept(',')) list.push(this.parseExpression());
    return list;
  }

  private parseExpression(minimum = 0): Expression {
    return this.nested(() => {
      let left: Expression = this.parseOperand();
      for (;;) {
        const operator = this.token.kind;
        const precedence = PRECEDENCE[operator];
        if (precedence === undefined || precedence[0] <= minimum) return left;
        this.advance();
        const right = this.parseExpression(precedence[1]);
        // C emits the instruction once it has read the right operand, so in an expression
        // that spans lines, errors are reported at its end.
        left = combine(operator, left, right, this.previousLine);
      }
    });
  }

  private parseOperand(): Expression {
    const { token } = this;
    const { line } = token;
    switch (token.kind) {
      case 'not':
      case '-':
      case '#': {
        this.advance();
        const operand = this.parseExpression(UNARY_PRECEDENCE);
        if (token.kind === '-' && operand.kind === 'number') {
          return { kind: 'number', value: -operand.value, line };
        }
        const kind = token.kind === 'not' ? 'not' : token.kind === '-' ? 'negate' : 'length';
        return { kind, operand, line: this.previousLine };
      }
      case '<number>':
        this.advance();
        return { kind: 'number', value: token.number, line };
      case '<string>':
        this.advance();
        return { kind: 'string', value: token.text, line };
      case 'nil':
      case 'true':
      case 'false':
        this.advance();
        return { kind: token.kind as 'nil' | 'true' | 'false', line };
      case '...':
        if (!this.scope.isVararg) this.fail("cannot use '...' outside a vararg function");
        this.advance();
        this.scope.usesVararg = true;
        return { kind: 'vararg', line };
      case '{':
        return this.parseTable();
      case 'function':
        this.advance();
        return { kind: 'function', body: this.parseFunctionBody(line, false), line };
      default:
        return this.parseSuffixed();
    }
  }

  /** A name or parenthesised expression followed by any number of indexes and calls. */
  private parseSuffixed(): Expression {
    let expression = this.parsePrimary();
    for (;;) {
      switch (this.token.kind) {
        case '.': {
          this.advance();
          const line = this.token.line;
          const key: Expression = { kind: 'string', value: this.expectName(), line };
          expression = { kind: 'index', object: expression, key, line };
          break;
        }
        case '[': {
          this.advance();
          const key = this.parseExpression();
          const { line } = this.expect(']');
          expression = { kind: 'index', object: expression, key, line };
          break;
        }
        case ':': {
          this.advance();
          const method = this.expectName();
          expression = this.parseCall(expression, method);
          break;
        }
        case '(':
        case '<string>':
        case '{':
          expression = this.parseCall(expression);
          break;
        default:
          return expression;
      }
    }
  }

  private parsePrimary(): Expression {
    const { kind, line } = this.token;
    if (kind === '<name>') return this.resolve(this.advance().text);
    if (kind === '(') {
      this.advance();
      const inner = this.parseExpression();
      this.expectMatch(')', '(', line);
      return { kind: 'parenthesized', inner, line };
    }
    return this.fail('unexpected symbol');
  }

  private parseCall(callee: Expression, method?: string): CallExpression {
    const { line } = this.token;
    let args: Expression[] = [];
    if (this.token.kind === '<string>') {
      args = [{ kind: 'string', value: this.advance().text, line }];
    } else if (this.token.kind === '{') {
      args = [this.parseTable()];
    } else if (this.token.kind === '(') {
      if (line !== this.previousLine) this.fail('ambiguous syntax (function call x new statement)');
      this.advance();
      if (!this.accept(')')) {
        args = this.parseExpressionList();
        this.expectMatch(')', '(', line);
      }
    } else {
      this.fail('function arguments expected');
    }
    return { kind: 'call', callee, method, args, line };
  }

  private parseTable(): TableExpression {
    const { line } = this.expect('{');
    const fields: { key?: Expression; value: Expression }[] = [];
    while (this.token.kind !== '}') {
      fields.push(this.parseField());
      if (!this.accept(',') && !this.accept(';')) break;
    }
    this.expectMatch('}', '{', line);
    return { kind: 'table', fields, line };
  }

  private parseField(): { key?: Expression; value: Expression } {
    const { line } = this.token;
    if (this.accept('[')) {
      const key = this.parseExpression();
      this.expect(']');
      this.expect('=');
      return { key, value: this.parseExpression() };
    }
    if (this.token.kind === '<name>') {
      this.lookahead = this.lexer.next();
      if (this.lookahead.kind === '=') {
        const key: Expression = { kind: 'string', value: this.advance().text, line };
        this.advance();
        return { key, value: this.parseExpression() };
      }
    }
    return { value: this.parseExpression() };
  }

  private parseFunctionBody(line: number, isMethod: boolean): FunctionBody {
    this.expect('(');
    const parameters = isMethod ? [this.newLocal('self')] : [];
    let isVararg = false;
    if (this.token.kind !== ')') {
      do {
        if (this.accept('...')) isVararg = true;
        else if (this.token.kind === '<name>') parameters.push(this.newLocal(this.advance().text));
        else this.fail("<name> or '...' expected");
      } while (!isVararg && this.accept(','));
    }
    this.scope = new FunctionScope(this.scope, isVararg, line);
    this.declare(...parameters);
    // Built with LUA_COMPAT_VARARG, 5.1 gives vararg functions an `arg` table unless they
    // mention `...`. The local exists either way.
    const legacyArg = isVararg ? this.newLocal('arg') : undefined;
    if (legacyArg) this.declare(legacyArg);
    this.expect(')');

    const body = this.parseBlock();
    const { scope } = this;
    const endLine = this.token.line;
    this.expectMatch('end', 'function', line);
    this.scope = scope.parent!;
    return {
      line,
      endLine,
      parameters,
      isVararg,
      legacyArg,
      needsLegacyArg: isVararg && !scope.usesVararg,
      upvalues: scope.upvalues,
      body
    };
  }

  private resolve(name: string): Expression {
    const line = this.previousLine;
    const variable = this.scope.find(name);
    if (variable !== undefined) return { kind: 'local', variable, line };
    const index = this.scope.findUpvalue(name, (scope) => {
      if (scope.upvalues.length > MAX_UPVALUES) this.failLimit(scope, MAX_UPVALUES, 'upvalues');
    });
    if (index !== undefined) return { kind: 'upvalue', index, name, line };
    return { kind: 'global', name, line };
  }
}

function isAssignable(expression: Expression): expression is AssignmentTarget {
  const { kind } = expression;
  return kind === 'local' || kind === 'upvalue' || kind === 'global' || kind === 'index';
}

function combine(operator: string, left: Expression, right: Expression, line: number): Expression {
  switch (operator) {
    case 'and':
    case 'or':
      return { kind: operator, left, right, line };
    case '..':
      // One instruction joins the whole chain, which avoids building every prefix.
      return right.kind === 'concat'
        ? { kind: 'concat', parts: [left, ...right.parts], line }
        : { kind: 'concat', parts: [left, right], line };
    case '==':
    case '~=':
    case '<':
    case '<=':
    case '>':
    case '>=':
      return { kind: 'comparison', operator: operator as ComparisonOperator, left, right, line };
    default:
      return foldConstants(operator as BinaryOperator, left, right, line);
  }
}

function foldConstants(operator: BinaryOperator, left: Expression, right: Expression, line: number): Expression {
  if (left.kind === 'number' && right.kind === 'number') {
    const value = arithmetic(operator, left.value, right.value);
    // NaN is left to run time, as in C. There, comparing it during constant lookup would fail.
    if (value === value) return { kind: 'number', value, line };
  }
  return { kind: 'binary', operator, left, right, line };
}

export function arithmetic(operator: BinaryOperator, a: number, b: number): number {
  switch (operator) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return a / b;
    case '%':
      return a - Math.floor(a / b) * b;
    case '^':
      return a ** b;
  }
}
