import { parseInt64 } from '../numbers.js';
import type { RedisValue } from '../values.js';

const MAX_EMBEDDED_STRING = 44;

/** The encoding Redis would pick for this value. Chests keep no trace of how a value came to be. */
export function encodingOf(v: RedisValue, config: ReadonlyMap<string, string>): string {
  const limit = (name: string) => Number(config.get(name));
  switch (v.type) {
    case 'string':
      if (parseInt64(v.value) !== null) return 'int';
      return v.value.length <= MAX_EMBEDDED_STRING ? 'embstr' : 'raw';
    case 'list':
      return 'quicklist';
    case 'hash': {
      const longest = limit('hash-max-listpack-value');
      const small = [...v.value].every(([field, value]) => field.length <= longest && value.length <= longest);
      return small && v.value.size <= limit('hash-max-listpack-entries') ? 'listpack' : 'hashtable';
    }
    case 'set': {
      const integers = [...v.value].every((member) => parseInt64(member) !== null);
      return integers && v.value.size <= limit('set-max-intset-entries') ? 'intset' : 'hashtable';
    }
    case 'zset': {
      const longest = limit('zset-max-listpack-value');
      const small = [...v.value].every(({ member }) => member.length <= longest);
      return small && v.value.size <= limit('zset-max-listpack-entries') ? 'listpack' : 'skiplist';
    }
    case 'stream':
      return 'stream';
  }
}
