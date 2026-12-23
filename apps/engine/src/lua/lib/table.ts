import { RaisedError } from '../errors.js';
import { isStringLike, isTruthy, toText, type Interpreter } from '../interpreter.js';
import type { LuaTable } from '../table.js';
import { typeName, type LuaValue } from '../value.js';
import { checkFunction, checkInt, checkTable, createLibrary, optionalInt, optionalString } from './args.js';

export function createTableLibrary(vm: Interpreter): LuaTable {
  return createLibrary({
    concat(args) {
      const separator = optionalString(args, 1, '');
      const table = checkTable(args, 0);
      const first = optionalInt(args, 2, 1);
      const last = args[3] === undefined ? table.length() : checkInt(args, 3);
      const pieces: string[] = [];
      for (let i = first; i <= last; i++) {
        const value = table.get(i);
        if (!isStringLike(value)) {
          throw new RaisedError(`invalid value (${typeName(value)}) at index ${i} in table for 'concat'`);
        }
        pieces.push(toText(value));
      }
      return [pieces.join(separator)];
    },
    foreach(args) {
      const table = checkTable(args, 0);
      const callback = checkFunction(args, 1);
      for (const entry of table.entries()) {
        const [result] = vm.call(callback, entry);
        if (result !== undefined) return [result];
      }
      return [];
    },
    foreachi(args) {
      const table = checkTable(args, 0);
      const callback = checkFunction(args, 1);
      const length = table.length();
      for (let i = 1; i <= length; i++) {
        const [result] = vm.call(callback, [i, table.get(i)]);
        if (result !== undefined) return [result];
      }
      return [];
    },
    getn: (args) => [checkTable(args, 0).length()],
    maxn(args) {
      let highest = 0;
      for (const [key] of checkTable(args, 0).entries()) {
        if (typeof key === 'number' && key > highest) highest = key;
      }
      return [highest];
    },
    insert(args) {
      const table = checkTable(args, 0);
      let end = table.length() + 1;
      if (args.length === 2) {
        vm.rawSet(table, end, args[1]);
      } else if (args.length === 3) {
        const position = checkInt(args, 1);
        if (position > end) end = position;
        for (let i = end; i > position; i--) vm.rawSet(table, i, table.get(i - 1));
        vm.rawSet(table, position, args[2]);
      } else {
        throw new RaisedError("wrong number of arguments to 'insert'");
      }
      return [];
    },
    remove(args) {
      const table = checkTable(args, 0);
      const end = table.length();
      const position = optionalInt(args, 1, end);
      if (position < 1 || position > end) return [];
      const removed = table.get(position);
      for (let i = position; i < end; i++) vm.rawSet(table, i, table.get(i + 1));
      vm.rawSet(table, end, undefined);
      return [removed];
    },
    setn() {
      throw new RaisedError("'setn' is obsolete");
    },
    sort(args) {
      const table = checkTable(args, 0);
      const length = table.length();
      const comparator = args[1] === undefined ? undefined : checkFunction(args, 1);
      const values = table.toArray();
      try {
        quicksort(
          values,
          comparator === undefined
            ? (a, b) => vm.lessThan(a, b)
            : (a, b) => isTruthy(vm.call(comparator, [a, b])[0])
        );
      } finally {
        for (let i = 0; i < length; i++) vm.rawSet(table, i + 1, values[i]);
      }
      return [];
    }
  });
}

/**
 * The algorithm of ltablib.c, step for step. It is not stable, so the order of equal
 * elements depends on exactly which comparisons and swaps are made, and results have to
 * match those of real Redis. Array.prototype.sort would also hide invalid comparators.
 */
function quicksort(values: LuaValue[], isLess: (a: LuaValue, b: LuaValue) => boolean): void {
  const swap = (i: number, j: number) => {
    const held = values[i];
    values[i] = values[j];
    values[j] = held;
  };

  const sortRange = (from: number, to: number) => {
    let low = from;
    let high = to;
    while (low < high) {
      if (isLess(values[high], values[low])) swap(low, high);
      if (high - low === 1) return;
      const middle = (low + high) >>> 1;
      if (isLess(values[middle], values[low])) swap(middle, low);
      else if (isLess(values[high], values[middle])) swap(middle, high);
      if (high - low === 2) return;

      const pivot = values[middle];
      swap(middle, high - 1);
      let i = low;
      let j = high - 1;
      for (;;) {
        while (isLess(values[++i], pivot)) {
          if (i > high) throw new RaisedError('invalid order function for sorting');
        }
        while (isLess(pivot, values[--j])) {
          if (j < low) throw new RaisedError('invalid order function for sorting');
        }
        if (j < i) break;
        swap(i, j);
      }
      swap(high - 1, i);

      // Recurse into the smaller half, which bounds the depth to log2(n).
      if (i - low < high - i) {
        sortRange(low, i - 1);
        low = i + 1;
      } else {
        sortRange(i + 1, high);
        high = i - 1;
      }
    }
  };
  sortRange(0, values.length - 1);
}
