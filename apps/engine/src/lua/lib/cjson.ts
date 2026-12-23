import type { Meter } from './args.js';
import { ArgumentError, RaisedError } from '../errors.js';
import { formatGeneral, parseNumber } from '../numbers.js';
import { LuaTable } from '../table.js';
import { NULL_POINTER, typeName, type LuaValue } from '../value.js';
import { checkInteger, checkOption, checkString, createLibrary } from './args.js';

const INT_MAX = 2 ** 31 - 1;

type InvalidNumbers = 'off' | 'on' | 'null';

interface Config {
  sparseConvert: boolean;
  sparseRatio: number;
  sparseSafe: number;
  encodeMaxDepth: number;
  decodeMaxDepth: number;
  encodeInvalidNumbers: InvalidNumbers;
  decodeInvalidNumbers: boolean;
  keepBuffer: boolean;
  precision: number;
}

/**
 * lua-cjson 2.1.0, as bundled with Redis. Every instance made by `cjson.new` has its own
 * settings; calling a setter without arguments reads the current value.
 */
export function createCjsonLibrary(meter: Meter): LuaTable {
  const config: Config = {
    sparseConvert: false,
    sparseRatio: 2,
    sparseSafe: 10,
    encodeMaxDepth: 1000,
    decodeMaxDepth: 1000,
    encodeInvalidNumbers: 'off',
    decodeInvalidNumbers: true,
    keepBuffer: true,
    precision: 14
  };

  const library = createLibrary({
    encode(args) {
      if (args.length !== 1) throw new ArgumentError(1, 'expected 1 argument');
      return [new Encoder(config, meter).encode(args[0], 0)];
    },
    decode(args) {
      if (args.length !== 1) throw new ArgumentError(1, 'expected 1 argument');
      return [new Decoder(checkString(args, 0), config).decode()];
    },
    encode_sparse_array(args) {
      limitArguments(args, 3);
      config.sparseConvert = booleanSetting(args, 0, config.sparseConvert);
      config.sparseRatio = integerSetting(args, 1, config.sparseRatio, 0, INT_MAX);
      config.sparseSafe = integerSetting(args, 2, config.sparseSafe, 0, INT_MAX);
      return [config.sparseConvert, config.sparseRatio, config.sparseSafe];
    },
    encode_max_depth(args) {
      limitArguments(args, 1);
      return [(config.encodeMaxDepth = integerSetting(args, 0, config.encodeMaxDepth, 1, INT_MAX))];
    },
    decode_max_depth(args) {
      limitArguments(args, 1);
      return [(config.decodeMaxDepth = integerSetting(args, 0, config.decodeMaxDepth, 1, INT_MAX))];
    },
    encode_number_precision(args) {
      limitArguments(args, 1);
      return [(config.precision = integerSetting(args, 0, config.precision, 1, 14))];
    },
    encode_keep_buffer(args) {
      // Only an allocation strategy in C. Kept so that scripts can still set and read it.
      limitArguments(args, 1);
      return [(config.keepBuffer = booleanSetting(args, 0, config.keepBuffer))];
    },
    encode_invalid_numbers(args) {
      limitArguments(args, 1);
      const [value] = args;
      if (typeof value === 'boolean') config.encodeInvalidNumbers = value ? 'on' : 'off';
      else if (value !== undefined) config.encodeInvalidNumbers = checkOption(args, 0, ['off', 'on', 'null']);
      const setting = config.encodeInvalidNumbers;
      return [setting === 'null' ? setting : setting === 'on'];
    },
    decode_invalid_numbers(args) {
      limitArguments(args, 1);
      return [(config.decodeInvalidNumbers = booleanSetting(args, 0, config.decodeInvalidNumbers))];
    },
    new: () => [createCjsonLibrary(meter)]
  });
  library.set('null', NULL_POINTER);
  library.set('_NAME', 'cjson');
  library.set('_VERSION', '2.1.0');
  return library;
}

function limitArguments(args: LuaValue[], limit: number): void {
  if (args.length > limit) throw new ArgumentError(limit + 1, 'found too many arguments');
}

function integerSetting(args: LuaValue[], index: number, current: number, min: number, max: number): number {
  if (args[index] === undefined) return current;
  const value = checkInteger(args, index);
  if (value < min || value > max) {
    throw new ArgumentError(index + 1, `expected integer between ${min} and ${max}`);
  }
  return value;
}

function booleanSetting(args: LuaValue[], index: number, current: boolean): boolean {
  const value = args[index];
  if (value === undefined) return current;
  return typeof value === 'boolean' ? value : checkOption(args, index, ['off', 'on']) === 'on';
}

// Encoding

/** cjson also escapes "/" and DEL, which JSON does not ask for. */
const NEEDS_ESCAPE = /[\x00-\x1f"\\/\x7f]/g;
const SHORT_ESCAPES: Record<string, string> = {
  '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\', '/': '\\/'
};

function quote(text: string): string {
  const escaped = text.replace(
    NEEDS_ESCAPE,
    (c) => SHORT_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
  return `"${escaped}"`;
}

class Encoder {
  constructor(private readonly config: Config, private readonly meter: Meter) {}

  encode(value: LuaValue, depth: number): string {
    this.meter.spend(typeof value === 'string' ? 1 + (value.length >> 6) : 1);
    if (value === undefined || value === NULL_POINTER) return 'null';
    if (typeof value === 'string') return quote(value);
    if (typeof value === 'number') return this.number(value);
    if (typeof value === 'boolean') return String(value);
    if (value instanceof LuaTable) return this.table(value, depth + 1);
    throw this.failure(value, 'type not supported');
  }

  private failure(value: LuaValue, reason: string): RaisedError {
    return new RaisedError(`Cannot serialise ${typeName(value)}: ${reason}`);
  }

  private number(n: number): string {
    if (!Number.isFinite(n)) {
      switch (this.config.encodeInvalidNumbers) {
        case 'off':
          throw this.failure(n, 'must not be NaN or Inf');
        case 'null':
          return 'null';
        case 'on':
          if (n !== n) return 'nan';
      }
    }
    return formatGeneral(n, this.config.precision);
  }

  private table(table: LuaTable, depth: number): string {
    if (depth > this.config.encodeMaxDepth) {
      throw new RaisedError(`Cannot serialise, excessive nesting (${depth})`);
    }
    const length = this.arrayLength(table);
    if (length > 0) {
      const items: string[] = [];
      for (let i = 1; i <= length; i++) items.push(this.encode(table.get(i), depth));
      return `[${items.join(',')}]`;
    }
    const members: string[] = [];
    for (const [key, value] of table.entries()) {
      let name: string;
      if (typeof key === 'string') name = quote(key);
      else if (typeof key === 'number') name = `"${this.number(key)}"`;
      else throw this.failure(key, 'table key must be a number or string');
      members.push(`${name}:${this.encode(value, depth)}`);
    }
    return `{${members.join(',')}}`;
  }

  /** The length to encode an array with. Anything below 1 means it has to become an object. */
  private arrayLength(table: LuaTable): number {
    let highest = 0;
    let count = 0;
    for (const [key] of table.entries()) {
      if (typeof key !== 'number' || key < 1 || Math.floor(key) !== key) return 0;
      // Stored in a C int, where anything too large becomes INT_MIN and then never counts.
      if (key > highest) highest = key > INT_MAX ? -INT_MAX - 1 : key;
      count++;
    }
    const { sparseConvert, sparseRatio, sparseSafe } = this.config;
    if (sparseRatio > 0 && highest > count * sparseRatio && highest > sparseSafe) {
      if (!sparseConvert) throw this.failure(table, 'excessively sparse array');
      return 0;
    }
    return highest;
  }
}

// Decoding

type TokenType =
  | 'T_OBJ_BEGIN' | 'T_OBJ_END' | 'T_ARR_BEGIN' | 'T_ARR_END' | 'T_STRING' | 'T_NUMBER'
  | 'T_BOOLEAN' | 'T_NULL' | 'T_COLON' | 'T_COMMA' | 'T_END' | 'T_ERROR';

interface JsonToken {
  type: TokenType;
  index: number;
  value?: LuaValue;
  /** What is wrong, for T_ERROR. */
  problem?: string;
}

const PUNCTUATION: Record<string, TokenType> = {
  '{': 'T_OBJ_BEGIN', '}': 'T_OBJ_END', '[': 'T_ARR_BEGIN', ']': 'T_ARR_END', ':': 'T_COLON', ',': 'T_COMMA'
};
const KEYWORDS: [text: string, type: TokenType, value: LuaValue][] = [
  ['true', 'T_BOOLEAN', true],
  ['false', 'T_BOOLEAN', false],
  ['null', 'T_NULL', NULL_POINTER]
];
const UNESCAPED: Record<string, string> = {
  '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t'
};

/** What strtod accepts, which is more than JSON allows: hexadecimal, "inf" and "nan". */
const NUMBER = /[+-]?(?:0x(?:[0-9a-f]+\.?[0-9a-f]*|\.[0-9a-f]+)(?:p[+-]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)/iy;
const INVALID_NUMBER = /\+|-?(?:0[x0-9]|inf|nan)/iy;
/** A stretch of string contents without anything special in it. */
const PLAIN_TEXT = /[^"\\\0]*/y;
const HEX4 = /[0-9a-fA-F]{4}/y;

class Decoder {
  private at = 0;
  private depth = 0;

  constructor(private readonly text: string, private readonly config: Config) {
    if (text.length >= 2 && (text[0] === '\0' || text[1] === '\0')) {
      throw new RaisedError('JSON parser does not support UTF-16 or UTF-32');
    }
  }

  decode(): LuaValue {
    const value = this.value(this.next());
    const rest = this.next();
    if (rest.type !== 'T_END') throw this.unexpected('the end', rest);
    return value;
  }

  private unexpected(expected: string, token: JsonToken): RaisedError {
    const found = token.problem ?? token.type;
    return new RaisedError(`Expected ${expected} but found ${found} at character ${token.index + 1}`);
  }

  private value(token: JsonToken): LuaValue {
    switch (token.type) {
      case 'T_STRING':
      case 'T_NUMBER':
      case 'T_BOOLEAN':
      case 'T_NULL':
        return token.value;
      case 'T_OBJ_BEGIN':
        return this.object();
      case 'T_ARR_BEGIN':
        return this.array();
      default:
        throw this.unexpected('value', token);
    }
  }

  private descend(): void {
    if (++this.depth > this.config.decodeMaxDepth) {
      throw new RaisedError(`Found too many nested data structures (${this.depth}) at character ${this.at}`);
    }
  }

  private object(): LuaTable {
    this.descend();
    const table = new LuaTable();
    let token = this.next();
    while (token.type !== 'T_OBJ_END') {
      if (token.type !== 'T_STRING') throw this.unexpected('object key string', token);
      const key = token.value;
      token = this.next();
      if (token.type !== 'T_COLON') throw this.unexpected('colon', token);
      table.set(key, this.value(this.next()));
      token = this.next();
      if (token.type === 'T_OBJ_END') break;
      if (token.type !== 'T_COMMA') throw this.unexpected('comma or object end', token);
      token = this.next();
      // Only an empty object may close here; after a comma there has to be a key.
      if (token.type === 'T_OBJ_END') throw this.unexpected('object key string', token);
    }
    this.depth--;
    return table;
  }

  private array(): LuaTable {
    this.descend();
    const table = new LuaTable();
    let token = this.next();
    if (token.type !== 'T_ARR_END') {
      for (let i = 1; ; i++) {
        table.set(i, this.value(token));
        token = this.next();
        if (token.type === 'T_ARR_END') break;
        if (token.type !== 'T_COMMA') throw this.unexpected('comma or array end', token);
        token = this.next();
      }
    }
    this.depth--;
    return table;
  }

  private error(problem: string): JsonToken {
    return { type: 'T_ERROR', index: this.at, problem };
  }

  private next(): JsonToken {
    const { text } = this;
    while (this.at < text.length && ' \t\n\r'.includes(text[this.at])) this.at++;
    const index = this.at;
    const c = text.charAt(index);
    // As in C, a NUL ends the document no matter what comes after it.
    if (c === '' || c === '\0') return { type: 'T_END', index };

    const punctuation = PUNCTUATION[c];
    if (punctuation !== undefined) {
      this.at++;
      return { type: punctuation, index };
    }
    if (c === '"') return this.string();
    if (c === '-' || (c >= '0' && c <= '9')) {
      if (!this.config.decodeInvalidNumbers && matchAt(INVALID_NUMBER, text, index) !== undefined) {
        return this.error('invalid number');
      }
      return this.number();
    }
    for (const [keyword, type, value] of KEYWORDS) {
      if (text.startsWith(keyword, index)) {
        this.at += keyword.length;
        return { type, index, value };
      }
    }
    if (this.config.decodeInvalidNumbers && matchAt(INVALID_NUMBER, text, index) !== undefined) {
      return this.number();
    }
    return this.error('invalid token');
  }

  private number(): JsonToken {
    const index = this.at;
    const literal = matchAt(NUMBER, this.text, index);
    if (literal === undefined) return this.error('invalid number');
    this.at += literal.length;
    return { type: 'T_NUMBER', index, value: parseNumber(literal) };
  }

  private string(): JsonToken {
    const { text } = this;
    const index = this.at++;
    let value = '';
    for (;;) {
      const plain = matchAt(PLAIN_TEXT, text, this.at) ?? '';
      value += plain;
      this.at += plain.length;
      const c = text.charAt(this.at);
      if (c === '"') {
        this.at++;
        return { type: 'T_STRING', index, value };
      }
      if (c !== '\\') return this.error('unexpected end of string');
      const escape = text.charAt(this.at + 1);
      if (escape === 'u') {
        const encoded = this.unicodeEscape();
        if (encoded === undefined) return this.error('invalid unicode escape code');
        value += encoded;
      } else {
        const unescaped = UNESCAPED[escape];
        if (unescaped === undefined) return this.error('invalid escape code');
        value += unescaped;
        this.at += 2;
      }
    }
  }

  /** Reads a \uXXXX escape, or a surrogate pair of them, as UTF-8 bytes. */
  private unicodeEscape(): string | undefined {
    const unit = this.hex4(this.at + 2);
    if (unit === undefined) return undefined;
    let codepoint = unit;
    let length = 6;
    if ((unit & 0xf800) === 0xd800) {
      const isLow = (unit & 0x400) !== 0;
      const low = this.text.startsWith('\\u', this.at + 6) ? this.hex4(this.at + 8) : undefined;
      if (isLow || low === undefined || (low & 0xfc00) !== 0xdc00) return undefined;
      codepoint = 0x10000 + ((unit & 0x3ff) << 10) + (low & 0x3ff);
      length = 12;
    }
    this.at += length;
    return encodeUtf8(codepoint);
  }

  private hex4(at: number): number | undefined {
    const digits = matchAt(HEX4, this.text, at);
    return digits === undefined ? undefined : parseInt(digits, 16);
  }
}

/** Runs a sticky expression at a position and returns the text it matched. */
function matchAt(expression: RegExp, text: string, at: number): string | undefined {
  expression.lastIndex = at;
  return expression.exec(text)?.[0];
}

function encodeUtf8(codepoint: number): string {
  if (codepoint < 0x80) return String.fromCharCode(codepoint);
  const continuation = (shift: number) => 0x80 | ((codepoint >> shift) & 0x3f);
  if (codepoint < 0x800) return String.fromCharCode(0xc0 | (codepoint >> 6), continuation(0));
  if (codepoint < 0x10000) {
    return String.fromCharCode(0xe0 | (codepoint >> 12), continuation(6), continuation(0));
  }
  return String.fromCharCode(0xf0 | (codepoint >> 18), continuation(12), continuation(6), continuation(0));
}
