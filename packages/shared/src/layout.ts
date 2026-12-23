import type { ContainerSpec, RoomBlockPlan, RoomBlueprint, Vec3 } from './types.js';

/**
 * Deterministic warehouse room blueprint generator.
 *
 * Geometry (15 wide X, 11 deep Z, 6 tall Y):
 * - Open wall faces SOUTH (+Z = origin.z + 10) so point_x looks straight in.
 * - North wall (z = +1): 6 hash-bucket chests for strings, counters and pointers to books
 * - West wall (x = +1): META chest + OVERFLOW chest + 2 LIST chests (L0, L1)
 * - East wall (x = +13): 2 HASH barrels (H0, H1) + 2 SET chests (S0, S1)
 * - Shelf (y = +3): 2 STREAM barrels, 2 SORTED SET barrels and the JOURNAL barrel
 * - Wide central floor (x = 3..11, z = 3..8) so 3 Mineflayer workers pathfind freely
 *   without body-blocking each other.
 */
export const ROOM_WIDTH = 15;
export const ROOM_DEPTH = 11;
export const ROOM_HEIGHT = 6;
export const BUCKET_COUNT = 6;

export function getRegionOrigin(
  regionIndex: number,
  base: Vec3 = { x: 0, y: 64, z: 0 },
  spacing = 80
): Vec3 {
  const cols = 8;
  const col = regionIndex % cols;
  const row = Math.floor(regionIndex / cols);
  return {
    x: base.x + col * spacing,
    y: base.y,
    z: base.z + row * spacing
  };
}

export function buildRoomBlueprint(
  regionIndex: number,
  base: Vec3 = { x: 0, y: 64, z: 0 },
  spacing = 80
): RoomBlueprint {
  const origin = getRegionOrigin(regionIndex, base, spacing);
  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;

  const containers: ContainerSpec[] = [];
  const blocks: RoomBlockPlan[] = [];

  // 1. Floor (y = oy) with colored zone inlays
  for (let dx = 0; dx < ROOM_WIDTH; dx++) {
    for (let dz = 0; dz < ROOM_DEPTH; dz++) {
      let block = 'polished_deepslate';
      let role: RoomBlockPlan['role'] = 'floor';

      // Border trim
      if (dx === 0 || dx === ROOM_WIDTH - 1 || dz === 0 || dz === ROOM_DEPTH - 1) {
        block = 'deepslate_tiles';
        role = 'trim';
      } else if (dz === 2 && dx >= 2 && dx <= 12) {
        // North zone strip: Hash Buckets (cyan)
        block = 'cyan_concrete';
        role = 'zone_marker';
      } else if (dx === 2 && dz >= 3 && dz <= 8) {
        // West zone strip: Meta / Overflow / Lists (amber/emerald)
        block = dz <= 5 ? 'yellow_concrete' : 'lime_concrete';
        role = 'zone_marker';
      } else if (dx === 12 && dz >= 3 && dz <= 8) {
        // East zone strip: Hashes / Sets (orange/purple)
        block = dz <= 5 ? 'orange_concrete' : 'purple_concrete';
        role = 'zone_marker';
      } else if ((dx === 5 || dx === 9) && dz === 5) {
        block = 'sea_lantern';
        role = 'light';
      } else if ((dx + dz) % 2 === 0) {
        block = 'smooth_stone';
      }

      blocks.push({
        pos: { x: ox + dx, y: oy, z: oz + dz },
        block,
        role
      });
    }
  }

  // 2. Three walls: North (dz=0), West (dx=0), East (dx=ROOM_WIDTH-1).
  // South wall (dz=ROOM_DEPTH-1) is intentionally OPEN for point_x observation!
  for (let dy = 1; dy <= ROOM_HEIGHT - 1; dy++) {
    const isTrimRow = dy === 1 || dy === ROOM_HEIGHT - 1;

    // North wall
    for (let dx = 0; dx < ROOM_WIDTH; dx++) {
      const isPillar = dx === 0 || dx === ROOM_WIDTH - 1 || dx === 7;
      const isLight = dy === 4 && (dx === 3 || dx === 11);
      blocks.push({
        pos: { x: ox + dx, y: oy + dy, z: oz },
        block: isLight
          ? 'sea_lantern'
          : isPillar
            ? 'deepslate_bricks'
            : isTrimRow
              ? 'stone_bricks'
              : 'quartz_block',
        role: isLight ? 'light' : 'wall'
      });
    }

    // West & East walls (dz = 1..ROOM_DEPTH-1)
    for (let dz = 1; dz < ROOM_DEPTH; dz++) {
      const isCorner = dz === ROOM_DEPTH - 1;
      const isLight = dy === 4 && dz === 5;
      for (const dx of [0, ROOM_WIDTH - 1]) {
        blocks.push({
          pos: { x: ox + dx, y: oy + dy, z: oz + dz },
          block: isLight
            ? 'sea_lantern'
            : isCorner
              ? 'deepslate_bricks'
              : isTrimRow
                ? 'stone_bricks'
                : 'quartz_block',
          role: isLight ? 'light' : 'wall'
        });
      }
    }
  }

  // 3. Open-frame top beam along South edge (y = oy + ROOM_HEIGHT - 1) for crisp framing
  // (No full roof so Top-Down Warehouse View sees directly into the room!)
  for (let dx = 1; dx < ROOM_WIDTH - 1; dx++) {
    blocks.push({
      pos: { x: ox + dx, y: oy + ROOM_HEIGHT - 1, z: oz + ROOM_DEPTH - 1 },
      block: dx === 7 ? 'sea_lantern' : 'deepslate_bricks',
      role: dx === 7 ? 'light' : 'trim'
    });
  }

  // 4. Containers. Floor-standing ones keep an air block between them, because Minecraft merges
  // neighbouring chests into a double chest:
  //   North wall: 6 hash-bucket chests (strings and counters)
  //   West wall:  manifest, overflow books, 2 list chests
  //   East wall:  2 hash barrels, 2 set chests
  const bucketXs = [2, 4, 6, 8, 10, 12];
  bucketXs.forEach((dx, idx) => {
    const spec: ContainerSpec = {
      id: `bucket-${idx}`,
      label: `BUCKET #${idx}`,
      role: 'bucket',
      blockKind: 'chest',
      bucketIndex: idx,
      pos: { x: ox + dx, y: oy + 1, z: oz + 1 },
      standPos: { x: ox + dx, y: oy + 1, z: oz + 2 },
      facing: 'south',
      zoneColor: '#06b6d4'
    };
    containers.push(spec);
    blocks.push({
      pos: spec.pos,
      block: 'chest',
      facing: 'south',
      role: 'container',
      containerId: spec.id
    });
  });

  // West wall containers (facing east)
  const westSpecs: Omit<ContainerSpec, 'pos' | 'standPos' | 'facing'>[] = [
    { id: 'meta-0', label: 'META / MANIFEST', role: 'meta', blockKind: 'chest', zoneColor: '#eab308' },
    { id: 'overflow-0', label: 'OVERFLOW / BOOKS', role: 'overflow', blockKind: 'chest', zoneColor: '#f59e0b' },
    { id: 'list-0', label: 'LISTS #0', role: 'list', blockKind: 'chest', zoneColor: '#22c55e' },
    { id: 'list-1', label: 'LISTS #1', role: 'list', blockKind: 'chest', zoneColor: '#22c55e' }
  ];
  const westZs = [2, 4, 6, 8];
  westSpecs.forEach((item, i) => {
    const dz = westZs[i];
    const spec: ContainerSpec = {
      ...item,
      pos: { x: ox + 1, y: oy + 1, z: oz + dz },
      // Offset meta-0 stand tile by +1 Z so it never collides with bucket-0's (ox+2, oz+2)
      standPos: { x: ox + 2, y: oy + 1, z: oz + (dz === 2 ? 3 : dz) },
      facing: 'east'
    };
    containers.push(spec);
    blocks.push({
      pos: spec.pos,
      block: spec.blockKind,
      facing: 'east',
      role: 'container',
      containerId: spec.id
    });
  });

  // East wall containers (facing west) — Barrels for Hashes, Chests for Sets
  const eastSpecs: Omit<ContainerSpec, 'pos' | 'standPos' | 'facing'>[] = [
    { id: 'hash-0', label: 'HASHES #0', role: 'hash', blockKind: 'barrel', zoneColor: '#f97316' },
    { id: 'hash-1', label: 'HASHES #1', role: 'hash', blockKind: 'barrel', zoneColor: '#f97316' },
    { id: 'set-0', label: 'SETS #0', role: 'set', blockKind: 'chest', zoneColor: '#a855f7' },
    { id: 'set-1', label: 'SETS #1', role: 'set', blockKind: 'chest', zoneColor: '#a855f7' }
  ];
  const eastZs = [2, 4, 6, 8];
  eastSpecs.forEach((item, i) => {
    const dz = eastZs[i];
    const spec: ContainerSpec = {
      ...item,
      pos: { x: ox + ROOM_WIDTH - 2, y: oy + 1, z: oz + dz },
      // Offset hash-0 stand tile by +1 Z so it never collides with bucket-5's (ox+12, oz+2)
      standPos: { x: ox + ROOM_WIDTH - 3, y: oy + 1, z: oz + (dz === 2 ? 3 : dz) },
      facing: 'west'
    };
    containers.push(spec);
    blocks.push({
      pos: spec.pos,
      block: spec.blockKind,
      facing: 'west',
      role: 'container',
      containerId: spec.id
    });
  });

  // Upper shelf, two blocks above the floor row and offset between its chests so that every
  // container keeps a standing tile of its own. Barrels, because they open under anything.
  const shelf: Array<Omit<ContainerSpec, 'blockKind' | 'pos' | 'standPos'> & { at: [dx: number, dz: number] }> = [
    { id: 'stream-0', label: 'STREAMS #0', role: 'stream', facing: 'east', zoneColor: '#14b8a6', at: [1, 5] },
    { id: 'stream-1', label: 'STREAMS #1', role: 'stream', facing: 'east', zoneColor: '#14b8a6', at: [1, 7] },
    { id: 'zset-0', label: 'SORTED SETS #0', role: 'zset', facing: 'west', zoneColor: '#84cc16', at: [ROOM_WIDTH - 2, 5] },
    { id: 'zset-1', label: 'SORTED SETS #1', role: 'zset', facing: 'west', zoneColor: '#84cc16', at: [ROOM_WIDTH - 2, 7] },
    { id: 'journal-0', label: 'JOURNAL', role: 'journal', facing: 'south', zoneColor: '#ef4444', at: [7, 1] }
  ];
  for (const { at: [dx, dz], ...item } of shelf) {
    const step = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[item.facing];
    const spec: ContainerSpec = {
      ...item,
      blockKind: 'barrel',
      pos: { x: ox + dx, y: oy + 3, z: oz + dz },
      standPos: { x: ox + dx + step[0], y: oy + 1, z: oz + dz + step[1] }
    };
    containers.push(spec);
    blocks.push({ pos: spec.pos, block: 'barrel', facing: spec.facing, role: 'container', containerId: spec.id });
  }

  // Designated camera position: point_x (framed cleanly through open South wall)
  const pointX = {
    position: { x: ox + ROOM_WIDTH / 2, y: oy + 4.6, z: oz + ROOM_DEPTH + 9.4 },
    target: { x: ox + ROOM_WIDTH / 2, y: oy + 2.0, z: oz + ROOM_DEPTH / 2 - 0.6 },
    fov: 46
  };

  // Top-Down Warehouse Blueprint camera (open ceiling!)
  const topDownCamera = {
    position: { x: ox + ROOM_WIDTH / 2, y: oy + 18.5, z: oz + ROOM_DEPTH / 2 + 0.01 },
    target: { x: ox + ROOM_WIDTH / 2, y: oy + 1.0, z: oz + ROOM_DEPTH / 2 },
    fov: 48
  };

  // 3 Worker spawn tiles inside the wide center floor
  const workerSpawns: Vec3[] = [
    { x: ox + 4.5, y: oy + 1, z: oz + 6.5 },
    { x: ox + 7.5, y: oy + 1, z: oz + 6.5 },
    { x: ox + 10.5, y: oy + 1, z: oz + 6.5 }
  ];

  return {
    regionIndex,
    origin,
    width: ROOM_WIDTH,
    depth: ROOM_DEPTH,
    height: ROOM_HEIGHT,
    pointX,
    topDownCamera,
    workerSpawns,
    containers,
    blocks
  };
}
