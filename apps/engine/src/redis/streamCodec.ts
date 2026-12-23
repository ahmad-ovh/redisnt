import {
  compareStreamIds,
  formatStreamId,
  readStreamId,
  Stream,
  type ConsumerGroup,
  type StreamNode
} from './stream.js';

const META = 'meta';
const ENTRY = 'e:';
const GROUP = 'g:';

/** Big counters travel as text: JSON numbers lose digits past 2^53. */
type StoredMeta = [
  lastId: string,
  maxDeletedId: string,
  entriesAdded: string,
  nodes: Array<[id: string, lastId: string, count: number, bytes: number, fieldNames: string[]]>
];
/**
 * Entries delivered together share everything but their ID, so they are stored as one batch.
 * That keeps the group small: it is a single element, rewritten by every XREADGROUP.
 */
type StoredBatch = [consumer: number, deliveredAt: number, deliveries: number, ids: string[]];
type StoredGroup = [
  lastDelivered: string,
  entriesRead: string | null,
  consumers: Array<[name: string, seenAt: number]>,
  pending: StoredBatch[]
];

export function streamToElements(stream: Stream): Map<string, string> {
  const nodes = stream.nodes.map((n): StoredMeta[3][number] => [
    formatStreamId(n.id),
    formatStreamId(n.lastId),
    n.count,
    n.bytes,
    n.fieldNames
  ]);
  const meta: StoredMeta = [
    formatStreamId(stream.lastId),
    formatStreamId(stream.maxDeletedId),
    String(stream.entriesAdded),
    nodes
  ];
  const out = new Map([[META, JSON.stringify(meta)]]);
  for (const entry of stream.entries) out.set(ENTRY + formatStreamId(entry.id), JSON.stringify(entry.fields));
  for (const [name, group] of stream.groups) out.set(GROUP + name, encodeGroup(group));
  return out;
}

export function streamFromElements(elements: ReadonlyMap<string, string>): Stream {
  const stream = new Stream();
  for (const [id, data] of elements) {
    if (id === META) {
      const [lastId, maxDeletedId, entriesAdded, nodes] = JSON.parse(data) as StoredMeta;
      stream.lastId = readStreamId(lastId);
      stream.maxDeletedId = readStreamId(maxDeletedId);
      stream.entriesAdded = BigInt(entriesAdded);
      stream.nodes = nodes.map(
        ([first, last, count, bytes, fieldNames]): StreamNode => ({
          id: readStreamId(first),
          lastId: readStreamId(last),
          count,
          bytes,
          fieldNames
        })
      );
    } else if (id.startsWith(ENTRY)) {
      stream.entries.push({ id: readStreamId(id.slice(ENTRY.length)), fields: JSON.parse(data) as string[] });
    } else {
      stream.groups.set(id.slice(GROUP.length), decodeGroup(data));
    }
  }
  stream.entries.sort((a, b) => compareStreamIds(a.id, b.id));
  return stream;
}

function encodeGroup({ lastDelivered, entriesRead, consumers, pending }: ConsumerGroup): string {
  const indexOf = new Map(Array.from(consumers.keys(), (name, i) => [name, i]));
  const batches: StoredBatch[] = [];
  for (const { id, consumer, deliveredAt, deliveries } of pending) {
    const owner = indexOf.get(consumer)!;
    const last = batches.at(-1);
    if (last && last[0] === owner && last[1] === deliveredAt && last[2] === deliveries) last[3].push(formatStreamId(id));
    else batches.push([owner, deliveredAt, deliveries, [formatStreamId(id)]]);
  }
  const stored: StoredGroup = [
    formatStreamId(lastDelivered),
    entriesRead === null ? null : String(entriesRead),
    Array.from(consumers, ([name, { seenAt }]) => [name, seenAt]),
    batches
  ];
  return JSON.stringify(stored);
}

function decodeGroup(data: string): ConsumerGroup {
  const [lastDelivered, entriesRead, consumers, batches] = JSON.parse(data) as StoredGroup;
  return {
    lastDelivered: readStreamId(lastDelivered),
    entriesRead: entriesRead === null ? null : BigInt(entriesRead),
    consumers: new Map(consumers.map(([name, seenAt]) => [name, { seenAt }])),
    pending: batches.flatMap(([owner, deliveredAt, deliveries, ids]) =>
      ids.map((id) => ({ id: readStreamId(id), consumer: consumers[owner][0], deliveredAt, deliveries }))
    )
  };
}
