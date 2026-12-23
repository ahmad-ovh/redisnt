import type {
  ContainerSnapshot,
  OperationEvent,
  RoomBlueprint,
  SlotItemSnapshot,
  WorkerSnapshot
} from '@redisnt/shared';
import { toText } from '../redis/bytes.js';
import type { EncodedMinecraftItem, StoredRecordEnvelope } from './itemCodec.js';

export interface DecodedSlot {
  slot: number;
  itemName: string;
  count: number;
  displayName: string;
  lore: string[];
  envelope: StoredRecordEnvelope | null;
}

export type SlotMutation =
  | { op: 'put'; slot: number; item: EncodedMinecraftItem }
  | { op: 'clear'; slot: number };

export interface PhysicalOpContext {
  dbId: string;
  traceId: string;
  blueprint: RoomBlueprint;
  preferredWorkerIndex?: number;
  onEvent?: (event: Omit<OperationEvent, 'id' | 'timestamp'>) => void;
}

export interface PhysicalOpTiming {
  workerId: string;
  queueMs: number;
  travelMs: number;
  containerMs: number;
  persistenceMs: number;
}

export interface ContainerReadResult {
  slots: DecodedSlot[];
  snapshot: ContainerSnapshot;
  timing: PhysicalOpTiming;
}

export interface ContainerMutateResult<T> {
  result: T;
  slots: DecodedSlot[];
  snapshot: ContainerSnapshot;
  timing: PhysicalOpTiming;
}

export interface PhysicalStorageDriver {
  /** Shown by `INFO`; defaults to the real PaperMC backend. */
  readonly backendLabel?: string;

  ensureDatabaseBuilt(
    dbId: string,
    blueprint: RoomBlueprint,
    onProgress: (placed: number, total: number, block: { x: number; y: number; z: number; block: string; facing?: 'north' | 'south' | 'east' | 'west' }) => void,
    onEvent: (event: Omit<OperationEvent, 'id' | 'timestamp'>) => void
  ): Promise<void>;

  readContainer(
    containerId: string,
    ctx: PhysicalOpContext
  ): Promise<ContainerReadResult>;

  /**
   * One visit that reads a chest, decides, and writes. Mutations are carried out one by one in
   * the order given, and each is atomic: a crash leaves a slot either untouched or fully written.
   */
  mutateContainer<T>(
    containerId: string,
    ctx: PhysicalOpContext,
    mutator: (currentSlots: DecodedSlot[]) => { mutations: SlotMutation[]; result: T }
  ): Promise<ContainerMutateResult<T>>;

  reclaimRegion(dbId: string, blueprint: RoomBlueprint): Promise<void>;

  saveWorld(): Promise<void>;

  getWorkersForDb(dbId: string): WorkerSnapshot[];

  releaseDbWorkers(dbId: string): void;

  reassignDbId?(oldDbId: string, newDbId: string): void;

  getPoolCapacity?(): { busyWorkers: number; maxWorkers: number; availableWorkers: number };
}

export function decodedSlotsToSnapshot(
  containerId: string,
  blueprint: RoomBlueprint,
  decoded: DecodedSlot[],
  isOpen: boolean,
  lockedBy: string | null
): ContainerSnapshot {
  const spec = blueprint.containers.find((c) => c.id === containerId);
  const slots: SlotItemSnapshot[] = decoded.map((d) => ({
    slot: d.slot,
    itemName: d.itemName,
    count: d.count,
    displayName: d.displayName,
    lore: d.lore,
    redisKey: d.envelope && d.envelope.kind !== 'box' ? toText(d.envelope.key) : undefined,
    redisType:
      d.envelope?.kind === 'overflow_ptr'
        ? 'pointer'
        : d.envelope?.type,
    previewValue: d.envelope ? describeRecord(d.envelope) : undefined,
    expiresAt: d.envelope?.exp ?? null
  }));

  return {
    id: containerId,
    label: spec?.label ?? containerId,
    role: spec?.role ?? 'bucket',
    blockKind: spec?.blockKind ?? 'chest',
    pos: spec?.pos ?? { x: 0, y: 0, z: 0 },
    isOpen,
    lockedBy,
    slotCount: 27,
    usedSlots: slots.length,
    slots
  };
}

function describeRecord(env: StoredRecordEnvelope): string | undefined {
  switch (env.kind) {
    case 'hash_field':
      return toText(`${env.field}=${env.value ?? ''}`);
    case 'zset_member':
      return toText(`${env.value}=${env.field}`);
    case 'bundle':
      return `${env.elements?.length ?? 0} elements`;
    case 'box':
      return `${env.items?.length ?? 0} items`;
    case 'journal':
      return undefined;
    default:
      return env.value === undefined ? undefined : toText(env.value);
  }
}
