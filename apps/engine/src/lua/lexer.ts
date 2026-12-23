import { LuaError } from './errors.js';
import { parseNumber } from './numbers.js';

const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in',
  'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while'
]);

/**
 * The kind of a token. Keywords and operators are their own kind, so the parser can
 * compare against the text it expects to see. The rest are '<name>', '<string>', '<number>'
 * and '<eof>', which cannot occur in source as one token.
 */
export type TokenKind = string;

export interface Token {
  kind: TokenKind;
  /** The name, or the contents of a string literal. */
  text: string;
  /** The value of a number literal. */
  number: number;
  line: number;
  /** The token as written, for error messages. */
  raw: string;
}

const enum Char {
  Newline = 10,
  Return = 13,
  Quote = 34,
  Minus = 45,
  Dot = 46,
  Equals = 61,
  OpenBracket = 91,
  Backslash = 92,
  CloseBracket = 93
}

const ESCAPES: Record<string, string> = {
  a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v'
};

const isDigit = (c: number) => c >= 48 && c <= 57;
const isNameStart = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
const isNamePart = (c: number) => isNameStart(c) || isDigit(c);
const isNewline = (c: number) => c === Char.Newline || c === Char.Return;

/** Turns a chunk name into the form used in messages (luaO_chunkid). */
export function displayName(chunkName: string): string {
  const limit = 80;
  if (chunkName.startsWith('=')) return chunkName.slice(1, limit);
  if (chunkName.startsWith('@')) {
    const path = chunkName.slice(1);
    const room = limit - ' \'...\' '.length - 1;
    return path.length > room ? `...${path.slice(-room)}` : path;
  }
  // The name is source text, as with loadstring(code): show the start of its first line.
  const firstLine = chunkName.split(/[\r\n]/, 1)[0];
  const room = limit - ' [string "..."] '.length - 1;
  const shortened = firstLine.length > room ? firstLine.slice(0, room) : firstLine;
  return `[string "${shortened}${shortened.length < chunkName.length ? '...' : ''}"]`;
}

export class Lexer {
  private at = 0;
  private lineNumber = 1;

  constructor(private readonly source: string, private readonly chunk: string) {
    // A leading "#!" line is not skipped here: that is loadfile's job in C, and Redis
    // handles its own shebang before the script gets this far.
  }

  /** The line the reader has got to, which is where syntax errors are reported. */
  get line(): number {
    return this.lineNumber;
  }

  fail(message: string, near?: string): never {
    const suffix = near === undefined ? '' : ` near '${near.split('\0', 1)[0]}'`;
    const error = new LuaError(`${this.chunk}:${this.lineNumber}: ${message}${suffix}`);
    error.line = this.lineNumber;
    error.source = this.chunk;
    throw error;
  }

  next(): Token {
    const { source } = this;
    for (;;) {
      if (this.at >= source.length) return this.token('<eof>', '<eof>');
      const c = source.charCodeAt(this.at);

      if (isNewline(c)) {
        this.skipNewline();
      } else if (c === 32 || (c >= 9 && c <= 13)) {
        this.at++;
      } else if (c === Char.Minus && source.charCodeAt(this.at + 1) === Char.Minus) {
        this.skipComment();
      } else if (isNameStart(c)) {
        return this.readName();
      } else if (isDigit(c) || (c === Char.Dot && isDigit(source.charCodeAt(this.at + 1)))) {
        return this.readNumber();
      } else if (c === Char.Quote || c === 39) {
        return this.readString(c);
      } else if (c === Char.OpenBracket) {
        const level = this.longBracketLevel();
        if (level >= 0) return this.readLongString(level);
        if (level < -1) this.fail('invalid long string delimiter', source.slice(this.at, this.at - level));
        return this.readOperator();
      } else {
        return this.readOperator();
      }
    }
  }

  private token(kind: TokenKind, raw: string, text = raw, number = 0): Token {
    return { kind, text, number, raw, line: this.lineNumber };
  }

  /** Treats "\r\n" and "\n\r" as one line break. */
  private skipNewline(): void {
    const first = this.source.charCodeAt(this.at++);
    const second = this.source.charCodeAt(this.at);
    if (isNewline(second) && second !== first) this.at++;
    this.lineNumber++;
  }

  private skipComment(): void {
    this.at += 2;
    if (this.source.charCodeAt(this.at) === Char.OpenBracket) {
      const level = this.longBracketLevel();
      if (level >= 0) {
        this.readLongBracket(level, 'comment');
        return;
      }
    }
    while (this.at < this.source.length && !isNewline(this.source.charCodeAt(this.at))) this.at++;
  }

  private readName(): Token {
    const start = this.at;
    while (isNamePart(this.source.charCodeAt(this.at))) this.at++;
    const name = this.source.slice(start, this.at);
    return this.token(KEYWORDS.has(name) ? name : '<name>', name);
  }

  private readNumber(): Token {
    const { source } = this;
    const start = this.at;
    while (isDigit(source.charCodeAt(this.at)) || source.charCodeAt(this.at) === Char.Dot) this.at++;
    if (/[eE]/.test(source.charAt(this.at))) {
      this.at++;
      if (/[+-]/.test(source.charAt(this.at))) this.at++;
    }
    // Swallow anything glued to the literal, so that "3x" is one malformed number.
    while (isNamePart(source.charCodeAt(this.at))) this.at++;
    const raw = source.slice(start, this.at);
    const value = parseNumber(raw);
    if (value === undefined) this.fail('malformed number', raw);
    return this.token('<number>', raw, raw, value);
  }

  private readString(quote: number): Token {
    const { source } = this;
    const opening = source.charAt(this.at++);
    let text = '';
    for (;;) {
      if (this.at >= source.length) this.fail('unfinished string', '<eof>');
      const c = source.charCodeAt(this.at);
      if (c === quote) {
        this.at++;
        return this.token('<string>', opening + text + opening, text);
      }
      if (isNewline(c)) this.fail('unfinished string', opening + text);
      if (c === Char.Backslash) {
        this.at++;
        text += this.readEscape(opening + text);
      } else {
        text += source.charAt(this.at++);
      }
    }
  }

  private readEscape(before: string): string {
    const { source } = this;
    if (this.at >= source.length) return '';
    const c = source.charCodeAt(this.at);
    if (isNewline(c)) {
      this.skipNewline();
      return '\n';
    }
    if (isDigit(c)) {
      let code = 0;
      for (let i = 0; i < 3 && isDigit(source.charCodeAt(this.at)); i++) {
        code = code * 10 + source.charCodeAt(this.at++) - 48;
      }
      if (code > 255) this.fail('escape sequence too large', before);
      return String.fromCharCode(code);
    }
    const letter = source.charAt(this.at++);
    return ESCAPES[letter] ?? letter;
  }

  /**
   * Measures a possible `[==[` at the read position without consuming it. Returns the
   * number of equals signs, -1 for a lone bracket, or below -1 for one that is followed
   * by equals signs but never opens.
   */
  private longBracketLevel(): number {
    let end = this.at + 1;
    while (this.source.charCodeAt(end) === Char.Equals) end++;
    const level = end - this.at - 1;
    return this.source.charCodeAt(end) === Char.OpenBracket ? level : -level - 1;
  }

  private readLongString(level: number): Token {
    const text = this.readLongBracket(level, 'string');
    const equals = '='.repeat(level);
    return this.token('<string>', `[${equals}[${text}]${equals}]`, text);
  }

  private readLongBracket(level: number, what: 'string' | 'comment'): string {
    const { source } = this;
    this.at += level + 2;
    if (isNewline(source.charCodeAt(this.at))) this.skipNewline();
    const closing = `]${'='.repeat(level)}]`;
    let text = '';
    let start = this.at;
    for (;;) {
      if (this.at >= source.length) this.fail(`unfinished long ${what}`, '<eof>');
      const c = source.charCodeAt(this.at);
      if (c === Char.CloseBracket && source.startsWith(closing, this.at)) {
        text += source.slice(start, this.at);
        this.at += closing.length;
        return text;
      }
      if (isNewline(c)) {
        text += `${source.slice(start, this.at)}\n`;
        this.skipNewline();
        start = this.at;
      } else if (level === 0 && c === Char.OpenBracket && source.charCodeAt(this.at + 1) === c) {
        this.fail('nesting of [[...]] is deprecated', '[');
      } else {
        this.at++;
      }
    }
  }

  private readOperator(): Token {
    for (const length of [3, 2]) {
      const text = this.source.substr(this.at, length);
      if (text === '...' || text === '..' || text === '==' || text === '~=' || text === '<=' || text === '>=') {
        this.at += length;
        return this.token(text, text);
      }
    }
    const symbol = this.source.charAt(this.at++);
    const code = symbol.charCodeAt(0);
    const raw = code < 32 || code === 127 ? `char(${code})` : symbol;
    return this.token(symbol, raw);
  }
}
