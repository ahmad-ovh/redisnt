import type { ItemVisualKind, RedisDataType } from '@redisnt/shared';
import nbt from 'prismarine-nbt';
import { toBytes, toText } from '../redis/bytes.js';

/**
 * Threshold above which a Redis string value spills over into a Book & Quill
 * (`writable_book`) in the OVERFLOW chest with a Compass pointer in its hash bucket.
 */
export const LARGE_VALUE_THRESHOLD = 3072;
const LORE_CHUNK_SIZE = 200;
const BOOK_PAGE_SIZE = 230;
const PAYLOAD_PREFIX = 'R1:';

/** What one Minecraft item holds. All strings are byte strings (see `redis/bytes.ts`). */
export interface StoredRecordEnvelope {
  /** 1 stored text. 2 stores bytes, so binary values survive. Both are readable. */
  v: 1 | 2;
  kind:
    | 'string'
    | 'overflow_ptr'
    | 'overflow_book'
    | 'list_elem'
    | 'hash_field'
    | 'set_member'
    | 'zset_member'
    | 'stream_item'
    /** Up to 64 elements of one key in a single stack, for keys too big for one item each. */
    | 'bundle'
    | 'journal'
    | 'meta';
  key: string;
  type: RedisDataType | 'meta' | 'journal';
  value?: string;
  field?: string;
  seq?: number;
  elements?: Array<[id: string, data: string]>;
  exp?: number | null;
  rev: number;
  ptrContainerId?: string;
  ptrSlot?: number;
  /** A journal entry too big for one book is split: this is part `part[0]` of `part[1]`. */
  part?: [index: number, total: number];
  meta?: {
    dbId: string;
    regionIndex: number;
    createdAt: number;
    expiresAt: number;
    schemaVersion: number;
  };
}

export interface EncodedMinecraftItem {
  itemName: ItemVisualKind;
  count: number;
  displayName: string;
  lore: string[];
  nbtData: nbt.Compound;
}

/**
 * Deterministic 32-bit FNV-1a hash for mapping keys to hash-bucket chests and collection containers.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function isStrictIntegerString(val: string): boolean {
  if (!/^-?\d+$/.test(val)) return false;
  const n = Number(val);
  return Number.isSafeInteger(n);
}

function truncate(bytes: string, max: number): string {
  const text = toText(bytes);
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + '…';
}

function chunkString(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    out.push(text.slice(i, i + size));
  }
  return out;
}

const BUNDLE_ITEM: Partial<Record<StoredRecordEnvelope['type'], ItemVisualKind>> = {
  list: 'emerald',
  hash: 'name_tag',
  set: 'amethyst_shard',
  zset: 'experience_bottle',
  stream: 'echo_shard'
};

function describeStreamItem(id: string): string {
  if (id === 'meta') return '(info)';
  return id.startsWith('g:') ? `group ${truncate(id.slice(2), 16)}` : id.slice(2);
}

/**
 * Picks a visually distinct Minecraft item & stack count for a Redis record envelope.
 */
export function selectVisualItem(env: StoredRecordEnvelope): {
  itemName: ItemVisualKind;
  count: number;
  displayName: string;
  humanLines: string[];
} {
  switch (env.kind) {
    case 'meta':
      return {
        itemName: 'filled_map',
        count: 1,
        displayName: `DB Manifest: ${truncate(env.meta?.dbId ?? env.key, 24)}`,
        humanLines: [
          `Region #${env.meta?.regionIndex ?? 0} | Schema v${env.meta?.schemaVersion ?? 1}`,
          `Expires: ${env.meta?.expiresAt ? new Date(env.meta.expiresAt).toISOString() : 'none'}`
        ]
      };
    case 'overflow_ptr':
      return {
        itemName: 'compass',
        count: 1,
        displayName: `${truncate(env.key, 32)} -> Book`,
        humanLines: [
          `Type: STRING (Overflow Pointer)`,
          `Target: ${env.ptrContainerId} slot ${env.ptrSlot}`
        ]
      };
    case 'overflow_book':
      return {
        itemName: 'writable_book',
        count: 1,
        displayName: `Book: ${truncate(env.key, 32)}`,
        humanLines: [
          `Type: STRING (Large Book)`,
          `Bytes: ${(env.value ?? '').length}`
        ]
      };
    case 'list_elem':
      return {
        itemName: 'emerald',
        count: 1,
        displayName: `${truncate(env.key, 26)} [${env.seq ?? 0}]`,
        humanLines: [
          `Type: LIST element | Key: ${truncate(env.key, 28)}`,
          `Val: ${truncate(env.value ?? '', 36)}`
        ]
      };
    case 'hash_field':
      return {
        itemName: 'name_tag',
        count: 1,
        displayName: `${truncate(env.key, 18)}.${truncate(env.field ?? '', 18)}`,
        humanLines: [
          `Type: HASH | ${truncate(env.key, 20)}.${truncate(env.field ?? '', 20)}`,
          `Val: ${truncate(env.value ?? '', 36)}`
        ]
      };
    case 'set_member':
      return {
        itemName: 'amethyst_shard',
        count: 1,
        displayName: `${truncate(env.key, 20)} : ${truncate(env.value ?? '', 16)}`,
        humanLines: [
          `Type: SET member | Key: ${truncate(env.key, 28)}`,
          `Member: ${truncate(env.value ?? '', 36)}`
        ]
      };
    case 'zset_member':
      return {
        itemName: 'experience_bottle',
        count: 1,
        displayName: `${truncate(env.value ?? '', 24)}: ${truncate(env.field ?? '', 16)}`,
        humanLines: [
          `Type: SORTED SET member | Key: ${truncate(env.key, 28)}`,
          `Score: ${truncate(env.field ?? '', 24)}`
        ]
      };
    case 'stream_item':
      return {
        itemName: 'echo_shard',
        count: 1,
        displayName: `${truncate(env.key, 24)} ${describeStreamItem(env.field ?? '')}`,
        humanLines: [`Type: STREAM | Key: ${truncate(env.key, 28)}`, `Data: ${truncate(env.value ?? '', 36)}`]
      };
    case 'bundle': {
      const elements = env.elements ?? [];
      return {
        itemName: BUNDLE_ITEM[env.type] ?? 'paper',
        count: Math.max(1, Math.min(64, elements.length)),
        displayName: `${truncate(env.key, 26)} x${elements.length}`,
        humanLines: [
          `Type: ${env.type.toUpperCase()} | Key: ${truncate(env.key, 28)}`,
          `Holds: ${elements.length} elements in one stack`
        ]
      };
    }
    case 'journal':
      return {
        itemName: 'writable_book',
        count: 1,
        displayName: `Journal #${env.rev}`,
        humanLines: ['Unfinished commit. Replayed after a crash.', `Page ${(env.part?.[0] ?? 0) + 1}/${env.part?.[1] ?? 1}`]
      };
    case 'string':
    default: {
      const val = env.value ?? '';
      if (isStrictIntegerString(val)) {
        const num = Number(val);
        const visualStack = Math.max(1, Math.min(64, Math.abs(num) || 1));
        return {
          itemName: 'gold_nugget',
          count: visualStack,
          displayName: `${truncate(env.key, 28)} = ${truncate(val, 12)}`,
          humanLines: [
            `Type: INT/STRING | Key: ${truncate(env.key, 28)}`,
            `Val: ${truncate(val, 36)}`
          ]
        };
      }
      return {
        itemName: 'paper',
        count: 1,
        displayName: truncate(env.key, 36),
        humanLines: [
          `Type: STRING | Key: ${truncate(env.key, 28)}`,
          `Val: ${truncate(val, 36)}`
        ]
      };
    }
  }
}

/**
 * Encodes a Redis record envelope into Vanilla Minecraft 1.20.4 NBT (`display.Name`, `display.Lore`,
 * and `pages` for Book & Quill overflow). 100% vanilla-compatible without plugins.
 */
export function encodeRecordToItem(env: StoredRecordEnvelope): EncodedMinecraftItem {
  const visual = selectVisualItem(env);

  if (env.kind === 'overflow_book' || env.kind === 'journal') {
    // Books carry the payload in their pages, so the tooltip stays short.
    const rawJson = JSON.stringify(env);
    const b64 = Buffer.from(rawJson, 'utf8').toString('base64');
    const pages = chunkString(b64, BOOK_PAGE_SIZE);
    const lore = [
      ...visual.humanLines,
      ...(env.exp ? [`TTL: ${new Date(env.exp).toISOString()}`] : []),
      `${PAYLOAD_PREFIX}BOOK`
    ];

    const nbtData: nbt.Compound = {
      type: 'compound',
      value: {
        display: {
          type: 'compound',
          value: {
            Name: { type: 'string', value: JSON.stringify({ text: visual.displayName, italic: false }) },
            Lore: {
              type: 'list',
              value: {
                type: 'string',
                value: lore.map((line) => JSON.stringify({ text: line, italic: false }))
              }
            }
          }
        },
        pages: {
          type: 'list',
          value: {
            type: 'string',
            value: pages
          }
        }
      }
    };

    return {
      itemName: visual.itemName,
      count: visual.count,
      displayName: visual.displayName,
      lore,
      nbtData
    };
  }

  const b64 = Buffer.from(JSON.stringify(env), 'utf8').toString('base64');
  const payloadLines = chunkString(b64, LORE_CHUNK_SIZE).map((chunk) => `${PAYLOAD_PREFIX}${chunk}`);
  const lore = [
    ...visual.humanLines,
    ...(env.exp ? [`TTL: ${new Date(env.exp).toISOString()}`] : []),
    ...payloadLines
  ];

  const nbtData: nbt.Compound = {
    type: 'compound',
    value: {
      display: {
        type: 'compound',
        value: {
          Name: { type: 'string', value: JSON.stringify({ text: visual.displayName, italic: false }) },
          Lore: {
            type: 'list',
            value: {
              type: 'string',
              value: lore.map((line) => JSON.stringify({ text: line, italic: false }))
            }
          }
        }
      }
    }
  };

  return {
    itemName: visual.itemName,
    count: visual.count,
    displayName: visual.displayName,
    lore,
    nbtData
  };
}

const isEnvelope = (env: StoredRecordEnvelope | null): env is StoredRecordEnvelope => env?.v === 1 || env?.v === 2;

/** Records written before strings were bytes hold real text; turn that into its UTF-8 bytes. */
function upgradeEnvelope(env: StoredRecordEnvelope): StoredRecordEnvelope {
  if (env.v === 2) return env;
  const { value, field } = env;
  return {
    ...env,
    v: 2,
    key: toBytes(env.key),
    ...(value === undefined ? {} : { value: toBytes(value) }),
    ...(field === undefined ? {} : { field: toBytes(field) })
  };
}

function unwrapJsonText(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string') return parsed;
    if (parsed && typeof parsed.text === 'string') return parsed.text;
    return raw;
  } catch {
    return raw;
  }
}

/**
 * Decodes a Vanilla 1.20.4 Mineflayer/prismarine-item NBT compound back into a StoredRecordEnvelope.
 */
export function decodeRecordFromNbt(
  itemName: string,
  nbtData: nbt.Compound | null | undefined
): {
  envelope: StoredRecordEnvelope | null;
  displayName: string;
  lore: string[];
} {
  if (!nbtData) {
    return { envelope: null, displayName: itemName, lore: [] };
  }

  const simplified = nbt.simplify(nbtData) as Record<string, unknown>;
  const display = (simplified.display ?? {}) as Record<string, unknown>;
  const displayName =
    typeof display.Name === 'string' ? unwrapJsonText(display.Name) : itemName;

  const rawLore = Array.isArray(display.Lore) ? display.Lore : [];
  const lore = rawLore.map((line) => (typeof line === 'string' ? unwrapJsonText(line) : String(line)));

  // Check for Book & Quill overflow
  if (itemName === 'writable_book' && Array.isArray(simplified.pages)) {
    const b64 = (simplified.pages as unknown[])
      .map((p) => (typeof p === 'string' ? p : String(p)))
      .join('');
    try {
      const jsonStr = Buffer.from(b64, 'base64').toString('utf8');
      const env = JSON.parse(jsonStr) as StoredRecordEnvelope;
      if (isEnvelope(env)) {
        return { envelope: upgradeEnvelope(env), displayName, lore };
      }
    } catch {
      return { envelope: null, displayName, lore };
    }
  }

  // Decode Lore R1: base64 chunks
  const chunks = lore
    .filter((line) => line.startsWith(PAYLOAD_PREFIX))
    .map((line) => line.slice(PAYLOAD_PREFIX.length));

  if (chunks.length === 0) {
    return { envelope: null, displayName, lore };
  }

  try {
    const jsonStr = Buffer.from(chunks.join(''), 'base64').toString('utf8');
    const env = JSON.parse(jsonStr) as StoredRecordEnvelope;
    if (isEnvelope(env)) {
      return { envelope: upgradeEnvelope(env), displayName, lore };
    }
  } catch {
    return { envelope: null, displayName, lore };
  }

  return { envelope: null, displayName, lore };
}
