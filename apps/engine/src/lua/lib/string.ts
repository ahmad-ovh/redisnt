import { MAX_STRING_LENGTH } from '../value.js';
import { ArgumentError, RaisedError } from '../errors.js';
import { isStringLike, isTruthy, toText, type Interpreter } from '../interpreter.js';
import { LuaTable } from '../table.js';
import { HostFunction, LuaFunction, typeName, type LuaValue } from '../value.js';
import { checkInt, checkInteger, checkString, createLibrary, optionalInt, optionalInteger } from './args.js';
import { format } from './format.js';
import { PatternMatcher } from './pattern.js';

/** Characters that make a pattern more than plain text. */
const PATTERN_SPECIALS = /[\^$*+?.([%-]/;



/** Creates the library and makes it available as methods on strings. */
export function createStringLibrary(vm: Interpreter): LuaTable {
  const library = createLibrary({
    byte(args) {
      const text = checkString(args, 0);
      const start = absolutePosition(optionalInteger(args, 1, 1), text.length);
      const end = Math.min(absolutePosition(optionalInteger(args, 2, start), text.length), text.length);
      const codes: LuaValue[] = [];
      for (let i = Math.max(start, 1); i <= end; i++) codes.push(text.charCodeAt(i - 1));
      return codes;
    },
    char(args) {
      let text = '';
      for (let i = 0; i < args.length; i++) {
        const code = checkInt(args, i);
        if (code < 0 || code > 255) throw new ArgumentError(i + 1, 'invalid value');
        text += String.fromCharCode(code);
      }
      return [text];
    },
    dump() {
      // Redis refuses to load precompiled chunks, so there is nothing to do with one.
      throw new RaisedError('unable to dump given function');
    },
    find: (args) => search(vm, args, true),
    format: (args) => [format(args)],
    gfind: (args) => gmatch(vm, args),
    gmatch: (args) => gmatch(vm, args),
    gsub: (args) => substitute(vm, args),
    len: (args) => [checkString(args, 0).length],
    lower: (args) => [checkString(args, 0).replace(/[A-Z]+/g, (letters) => letters.toLowerCase())],
    match: (args) => search(vm, args, false),
    rep(args) {
      const text = checkString(args, 0);
      const count = Math.max(checkInt(args, 1), 0);
      if (text.length * count > MAX_STRING_LENGTH) throw new RaisedError('not enough memory', 0);
      return [text.repeat(count)];
    },
    reverse: (args) => [checkString(args, 0).split('').reverse().join('')],
    sub(args) {
      const text = checkString(args, 0);
      const start = absolutePosition(checkInteger(args, 1), text.length);
      const end = absolutePosition(optionalInteger(args, 2, -1), text.length);
      return [text.slice(Math.max(start, 1) - 1, Math.max(end, 0))];
    },
    upper: (args) => [checkString(args, 0).replace(/[a-z]+/g, (letters) => letters.toUpperCase())]
  });

  // The old name for gmatch is the very same function, not a copy.
  library.set('gfind', library.get('gmatch'));

  const metatable = new LuaTable();
  metatable.set('__index', library);
  vm.stringMetatable = metatable;
  return library;
}

/** Turns a position that may count from the end into one that counts from the start. */
function absolutePosition(position: number, length: number): number {
  const absolute = position < 0 ? position + length + 1 : position;
  return Math.max(absolute, 0);
}

/** `string.find` and `string.match`, which differ only in what they return. */
function search(vm: Interpreter, args: LuaValue[], isFind: boolean): LuaValue[] {
  const text = checkString(args, 0);
  const pattern = checkString(args, 1);
  const start = Math.min(Math.max(absolutePosition(optionalInteger(args, 2, 1), text.length) - 1, 0), text.length);

  if (isFind && (isTruthy(args[3]) || !PATTERN_SPECIALS.test(pattern))) {
    const at = text.indexOf(pattern, start);
    return at < 0 ? [undefined] : [at + 1, at + pattern.length];
  }

  const isAnchored = pattern.startsWith('^');
  const matcher = new PatternMatcher(text, pattern, vm);
  for (let at = start; at <= text.length; at++) {
    const end = matcher.matchAt(at, isAnchored ? 1 : 0);
    if (end >= 0) {
      return isFind ? [at + 1, end, ...matcher.explicitCaptures()] : matcher.captures(at, end);
    }
    if (isAnchored) break;
  }
  return [undefined];
}

function gmatch(vm: Interpreter, args: LuaValue[]): LuaValue[] {
  const text = checkString(args, 0);
  const pattern = checkString(args, 1);
  let position = 0;
  const iterator = new HostFunction('gmatch_iterator', () => {
    // A leading '^' is not an anchor here; it would make no sense in a loop.
    const matcher = new PatternMatcher(text, pattern, vm);
    for (let at = position; at <= text.length; at++) {
      const end = matcher.matchAt(at, 0);
      if (end < 0) continue;
      // Step over empty matches, or the loop would never advance.
      position = end === at ? end + 1 : end;
      return matcher.captures(at, end);
    }
    position = text.length + 1;
    return [undefined];
  });
  return [iterator];
}

function substitute(vm: Interpreter, args: LuaValue[]): LuaValue[] {
  const text = checkString(args, 0);
  const pattern = checkString(args, 1);
  const replacement = args[2];
  if (!isStringLike(replacement) && !(replacement instanceof LuaTable) && !(replacement instanceof LuaFunction)) {
    throw new ArgumentError(3, 'string/function/table expected');
  }
  const limit = optionalInt(args, 3, text.length + 1);

  const isAnchored = pattern.startsWith('^');
  const matcher = new PatternMatcher(text, pattern, vm);
  let result = '';
  let at = 0;
  let count = 0;
  while (count < limit) {
    const end = matcher.matchAt(at, isAnchored ? 1 : 0);
    if (end >= 0) {
      count++;
      result += expandReplacement(vm, matcher, replacement, text, at, end);
    }
    if (end > at) at = end;
    else if (at < text.length) result += text.charAt(at++);
    else break;
    if (isAnchored) break;
  }
  return [result + text.slice(at), count];
}

function expandReplacement(
  vm: Interpreter,
  matcher: PatternMatcher,
  replacement: string | number | LuaTable | LuaFunction,
  text: string,
  start: number,
  end: number
): string {
  if (isStringLike(replacement)) return expandTemplate(toText(replacement), matcher, start, end);
  const value =
    replacement instanceof LuaTable
      ? vm.index(replacement, matcher.capture(0, start, end))
      : vm.call(replacement, matcher.captures(start, end))[0];
  if (!isTruthy(value)) return text.slice(start, end);
  if (!isStringLike(value)) throw new RaisedError(`invalid replacement value (a ${typeName(value)})`);
  return toText(value);
}

/** Fills in %0 to %9. A percent sign makes any other character literal. */
function expandTemplate(template: string, matcher: PatternMatcher, start: number, end: number): string {
  if (!template.includes('%')) return template;
  let result = '';
  for (let i = 0; i < template.length; i++) {
    const c = template.charAt(i);
    if (c !== '%') {
      result += c;
      continue;
    }
    i++;
    // A trailing '%' picks up the terminating NUL of the C string.
    const next = i < template.length ? template.charAt(i) : '\0';
    if (next === '0') result += matcher.source.slice(start, end);
    else if (next >= '1' && next <= '9') result += toText(matcher.capture(Number(next) - 1, start, end));
    else result += next;
  }
  return result;
}
