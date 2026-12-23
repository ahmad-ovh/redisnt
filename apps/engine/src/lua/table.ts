import { LuaObject, NULL_POINTER, type LuaValue } from './value.js';

interface Node {
  readonly key: LuaValue;
  value: LuaValue;
  readonly hash: number;
  slot: number;
}

/** Largest array part, as a power of two (MAXBITS in ltable.c). */
const MAX_ARRAY_BITS = 26;

const float = new Float64Array(1);
const words = new Uint32Array(float.buffer);

/**
 * A Lua table that lays its entries out exactly like the C implementation.
 *
 * Traversal order and the result of `#` on arrays with holes are unspecified in Lua,
 * yet scripts observe both: `cjson.encode` of a table with string keys is the common
 * case. Real Redis gives the same answer every time because its hash function is not
 * seeded, so this class reproduces the array/hash split, main positions, collision
 * moves and growth policy of ltable.c and gives those same answers.
 *
 * Lookups do not walk collision chains. A Map finds the node, and the node vector
 * exists only to decide the order.
 */
export class LuaTable extends LuaObject {
  metatable: LuaTable | undefined = undefined;
  /** Set on globals and libraries. Enforced by the VM and by `rawset`, not by `set`. */
  readonly = false;

  /** Values for keys 1..length. The length is the allocated size, so it may hold nils. */
  private array: LuaValue[] = [];
  private nodes: (Node | undefined)[] = [];
  private index: Map<LuaValue, Node> | undefined = undefined;
  /** Free slots are handed out from the end of `nodes`; everything at or above this is taken. */
  private lastFree = 0;

  constructor(arraySize = 0, hashSize = 0) {
    super();
    if (arraySize > 0 || hashSize > 0) this.resize(arraySize, hashSize);
  }

  static fromArray(values: readonly LuaValue[]): LuaTable {
    const table = new LuaTable(values.length);
    for (let i = 0; i < values.length; i++) table.array[i] = values[i];
    return table;
  }

  get(key: LuaValue): LuaValue {
    if (typeof key === 'number') {
      const array = this.array;
      if (key > 0 && key <= array.length && Math.floor(key) === key) return array[key - 1];
    }
    const index = this.index;
    if (index === undefined) return undefined;
    const node = index.get(key);
    return node === undefined ? undefined : node.value;
  }

  /** Stores without consulting metatables. The key must not be nil or NaN. */
  set(key: LuaValue, value: LuaValue): void {
    if (typeof key === 'number') {
      const array = this.array;
      if (key > 0 && key <= array.length && Math.floor(key) === key) {
        array[key - 1] = value;
        return;
      }
    }
    const node = this.index?.get(key);
    if (node !== undefined) node.value = value;
    else this.insert({ key, value, hash: hashOf(key), slot: 0 });
  }

  /** A border of the table: some n where t[n] is not nil and t[n+1] is. */
  length(): number {
    const array = this.array;
    let high = array.length;
    if (high > 0 && array[high - 1] === undefined) {
      let low = 0;
      while (high - low > 1) {
        const middle = (low + high) >>> 1;
        if (array[middle - 1] === undefined) high = middle;
        else low = middle;
      }
      return low;
    }
    if (this.nodes.length === 0) return high;

    // The array part is full, so probe the hash part at doubling distances.
    let low = high;
    high++;
    while (this.get(high) !== undefined) {
      low = high;
      high *= 2;
    }
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (this.get(middle) === undefined) high = middle;
      else low = middle;
    }
    return low;
  }

  /**
   * Position of a key in traversal order, for use with {@link advance}. Nil gives the
   * position before the first entry, an unknown key gives undefined.
   *
   * Cleared entries keep their node, which is what makes it safe for a loop to assign
   * nil to the field it is visiting.
   */
  positionOf(key: LuaValue): number | undefined {
    if (key === undefined) return -1;
    if (typeof key === 'number' && key > 0 && key <= this.array.length && Math.floor(key) === key) {
      return key - 1;
    }
    const node = this.index?.get(key);
    return node === undefined ? undefined : this.array.length + node.slot;
  }

  /** The next position after `position` that holds a value, or -1 at the end. */
  advance(position: number): number {
    const { array, nodes } = this;
    let next = position + 1;
    for (; next < array.length; next++) {
      if (array[next] !== undefined) return next;
    }
    for (let slot = next - array.length; slot < nodes.length; slot++) {
      if (nodes[slot]?.value !== undefined) return array.length + slot;
    }
    return -1;
  }

  keyAt(position: number): LuaValue {
    const size = this.array.length;
    return position < size ? position + 1 : this.nodes[position - size]?.key;
  }

  valueAt(position: number): LuaValue {
    const size = this.array.length;
    return position < size ? this.array[position] : this.nodes[position - size]?.value;
  }

  /** Iterates over live entries in Lua's order. */
  *entries(): Generator<[key: LuaValue, value: LuaValue]> {
    for (let at = this.advance(-1); at >= 0; at = this.advance(at)) {
      yield [this.keyAt(at), this.valueAt(at)];
    }
  }

  /** Copies t[1]..t[#t] into a JavaScript array. */
  toArray(): LuaValue[] {
    const values = new Array<LuaValue>(this.length());
    for (let i = 0; i < values.length; i++) values[i] = this.get(i + 1);
    return values;
  }

  /** Grows the array part to at least `size`, as a table constructor does before filling it. */
  reserveArray(size: number): void {
    if (size > this.array.length) this.resize(size, this.nodes.length);
  }

  private mainSlot(node: Node): number {
    const size = this.nodes.length;
    const type = typeof node.key;
    // Strings and booleans hash well enough for a mask. Numbers and pointers tend to be
    // multiples of a power of two, so ltable.c takes them modulo an odd number.
    if (type === 'string' || type === 'boolean') return node.hash & (size - 1);
    return node.hash % ((size - 1) | 1);
  }

  private insert(node: Node): void {
    const { nodes } = this;
    if (nodes.length === 0) {
      this.rehashFor(node);
      return;
    }
    const slot = this.mainSlot(node);
    const occupant = nodes[slot];
    if (occupant === undefined || occupant.value === undefined) {
      if (occupant !== undefined) this.index!.delete(occupant.key);
      this.place(node, slot);
      return;
    }
    const free = this.takeFreeSlot();
    if (free < 0) {
      this.rehashFor(node);
    } else if (this.mainSlot(occupant) !== slot) {
      // The occupant only landed here after a collision; it has to give way.
      nodes[free] = occupant;
      occupant.slot = free;
      this.place(node, slot);
    } else {
      this.place(node, free);
    }
  }

  private place(node: Node, slot: number): void {
    this.nodes[slot] = node;
    node.slot = slot;
    (this.index ??= new Map()).set(node.key, node);
  }

  private takeFreeSlot(): number {
    while (this.lastFree > 0) {
      this.lastFree--;
      if (this.nodes[this.lastFree] === undefined) return this.lastFree;
    }
    return -1;
  }

  /** The hash part is full: recount all keys, choose new sizes, then insert `extra`. */
  private rehashFor(extra: Node): void {
    // histogram[i] counts the integer keys in (2^(i-1), 2^i].
    const histogram = new Array<number>(MAX_ARRAY_BITS + 1).fill(0);
    let integerKeys = 0;
    let total = 1;

    const { array } = this;
    let bucket = 0;
    let bucketEnd = 1;
    for (let i = 0; i < array.length; i++) {
      if (i >= bucketEnd) {
        bucket++;
        bucketEnd *= 2;
      }
      if (array[i] !== undefined) {
        histogram[bucket]++;
        integerKeys++;
        total++;
      }
    }
    for (const node of this.nodes) {
      if (node?.value === undefined) continue;
      total++;
      if (isArrayIndex(node.key)) {
        histogram[ceilLog2(node.key)]++;
        integerKeys++;
      }
    }
    if (isArrayIndex(extra.key)) {
      histogram[ceilLog2(extra.key)]++;
      integerKeys++;
    }

    // The array part gets the largest size of which more than half would be in use.
    let arraySize = 0;
    let inArray = 0;
    let seen = 0;
    for (let i = 0, size = 1; size / 2 < integerKeys; i++, size *= 2) {
      seen += histogram[i] ?? 0;
      if ((histogram[i] ?? 0) > 0 && seen > size / 2) {
        arraySize = size;
        inArray = seen;
      }
      if (seen === integerKeys) break;
    }
    this.resize(arraySize, total - inArray);
    this.set(extra.key, extra.value);
  }

  private resize(arraySize: number, hashSize: number): void {
    const { array, nodes: oldNodes } = this;
    this.nodes = [];
    if (hashSize > 0) {
      const size = 2 ** ceilLog2(hashSize);
      for (let i = 0; i < size; i++) this.nodes.push(undefined);
    }
    this.lastFree = this.nodes.length;

    const evicted = arraySize < array.length ? array.splice(arraySize) : [];
    while (array.length < arraySize) array.push(undefined);
    for (let i = 0; i < evicted.length; i++) {
      if (evicted[i] !== undefined) this.set(arraySize + i + 1, evicted[i]);
    }

    // Reinsertion runs backwards in C too, and the order decides who wins a collision.
    for (let i = oldNodes.length - 1; i >= 0; i--) {
      const node = oldNodes[i];
      if (node === undefined) continue;
      if (node.value === undefined) {
        this.index!.delete(node.key);
      } else if (typeof node.key === 'number' && isArrayIndex(node.key) && node.key <= arraySize) {
        this.index!.delete(node.key);
        array[node.key - 1] = node.value;
      } else {
        this.insert(node);
      }
    }
  }
}

function isArrayIndex(key: LuaValue): key is number {
  return typeof key === 'number' && key > 0 && key <= 2 ** MAX_ARRAY_BITS && Math.floor(key) === key;
}

function ceilLog2(n: number): number {
  return n <= 1 ? 0 : 32 - Math.clz32(n - 1);
}

function hashOf(key: LuaValue): number {
  switch (typeof key) {
    case 'string':
      return hashString(key);
    case 'number':
      if (key === 0) return 0;
      float[0] = key;
      return (words[0] + words[1]) >>> 0;
    case 'boolean':
      return key ? 1 : 0;
    case 'undefined':
      return 0;
  }
  return key === NULL_POINTER ? 0 : key.id;
}

/** luaS_newlstr's hash. Stock Lua samples long strings, but Redis's build reads them whole. */
function hashString(text: string): number {
  let hash = text.length;
  for (let i = text.length - 1; i >= 0; i--) {
    hash ^= (hash << 5) + (hash >>> 2) + text.charCodeAt(i);
  }
  return hash >>> 0;
}
