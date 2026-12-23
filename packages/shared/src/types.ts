export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CameraPose {
  position: Vec3;
  target: Vec3;
  fov: number;
}

export type RedisDataType = 'string' | 'list' | 'hash' | 'set' | 'zset' | 'stream';

export type ContainerRole = 'meta' | 'bucket' | 'list' | 'hash' | 'set' | 'zset' | 'stream' | 'overflow' | 'journal';

export type ContainerBlockKind = 'chest' | 'barrel';

export type ItemVisualKind =
  | 'paper'
  | 'gold_nugget'
  | 'emerald'
  | 'name_tag'
  | 'amethyst_shard'
  | 'writable_book'
  | 'filled_map'
  | 'compass'
  | 'clock'
  | 'experience_bottle'
  | 'echo_shard'
  | 'written_book'
  | 'shulker_box';

export interface ContainerSpec {
  id: string;
  label: string;
  role: ContainerRole;
  blockKind: ContainerBlockKind;
  bucketIndex?: number;
  pos: Vec3;
  standPos: Vec3;
  facing: 'north' | 'south' | 'east' | 'west';
  zoneColor: string;
}

export interface RoomBlockPlan {
  pos: Vec3;
  block: string;
  facing?: 'north' | 'south' | 'east' | 'west';
  role: 'floor' | 'wall' | 'trim' | 'light' | 'container' | 'zone_marker' | 'sign';
  signLines?: string[];
  containerId?: string;
}

export interface RoomBlueprint {
  regionIndex: number;
  origin: Vec3;
  width: number;
  depth: number;
  height: number;
  pointX: CameraPose;
  topDownCamera: CameraPose;
  workerSpawns: Vec3[];
  containers: ContainerSpec[];
  blocks: RoomBlockPlan[];
}

export interface SlotItemSnapshot {
  slot: number;
  itemName: ItemVisualKind | string;
  count: number;
  displayName: string;
  lore: string[];
  redisKey?: string;
  redisType?: RedisDataType | 'meta' | 'pointer' | 'journal';
  previewValue?: string;
  expiresAt?: number | null;
}

export interface ContainerSnapshot {
  id: string;
  label: string;
  role: ContainerRole;
  blockKind: ContainerBlockKind;
  pos: Vec3;
  isOpen: boolean;
  lockedBy: string | null;
  slotCount: number;
  usedSlots: number;
  slots: SlotItemSnapshot[];
}

export interface WorkerSnapshot {
  id: string;
  username: string;
  status: 'disconnected' | 'connecting' | 'idle' | 'building' | 'moving' | 'operating' | 'recovering';
  pos: Vec3;
  yaw: number;
  pitch: number;
  heldItem: string | null;
  currentTask: string | null;
  assignedDbId: string | null;
  targetContainerId: string | null;
}

export interface KeyRecordSummary {
  key: string;
  type: RedisDataType;
  preview: string;
  size: number;
  ttlMs: number | null;
  expiresAt: number | null;
  containerId: string;
  containerPos: Vec3;
  slots: number[];
  itemKind: ItemVisualKind;
  overflowContainerId?: string;
  revision: number;
}

export interface PlacedBlockSnapshot {
  x: number;
  y: number;
  z: number;
  block: string;
  facing?: 'north' | 'south' | 'east' | 'west';
}

export type OperationStage =
  | 'command_received'
  | 'worker_assigned'
  | 'worker_moving'
  | 'container_locked'
  | 'container_opened'
  | 'inventory_inspected'
  | 'item_transferred'
  | 'container_closed'
  | 'block_placed'
  | 'recovery_started'
  | 'recovery_completed'
  | 'command_completed'
  | 'command_error';

export interface OperationEvent {
  id: string;
  dbId: string;
  traceId: string;
  timestamp: number;
  stage: OperationStage;
  workerId?: string;
  containerId?: string;
  slot?: number;
  itemKind?: string;
  summary: string;
  details?: Record<string, unknown>;
}

export interface ExecutionTiming {
  totalMs: number;
  queueMs: number;
  travelMs: number;
  containerMs: number;
  persistenceMs: number;
}

export interface CommandTrace {
  traceId: string;
  dbId: string;
  rawCommand: string;
  respRequest: string;
  respResponse: string;
  formattedResult: string;
  ok: boolean;
  startedAt: number;
  completedAt: number;
  workersUsed: string[];
  containersTouched: string[];
  timing: ExecutionTiming;
  events: OperationEvent[];
}

export type DatabaseStatus = 'provisioning' | 'building' | 'recovering' | 'ready' | 'expired' | 'error';

export interface DatabaseStateSnapshot {
  dbId: string;
  regionIndex: number;
  status: DatabaseStatus;
  buildProgress: {
    placed: number;
    total: number;
  };
  createdAt: number;
  expiresAt: number;
  blueprint: RoomBlueprint;
  placedBlocks: PlacedBlockSnapshot[];
  workers: WorkerSnapshot[];
  containers: ContainerSnapshot[];
  keys: KeyRecordSummary[];
  recentTraces: CommandTrace[];
  recentEvents: OperationEvent[];
  stats: {
    totalCommands: number;
    reconstructions: number;
    activeWorkers: number;
  };
}

export interface CapacitySnapshot {
  activeDatabases: number;
  maxDatabases: number;
  availableSlots: number;
  busyWorkers: number;
  maxWorkers: number;
  atCapacity: boolean;
}

export interface ServerToClientMessage {
  type:
    | 'snapshot'
    | 'block_placed'
    | 'worker_update'
    | 'container_update'
    | 'operation_event'
    | 'command_trace'
    | 'keys_update'
    | 'status_update'
    | 'error';
  payload: unknown;
}
