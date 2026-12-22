import type { ContainerSpec, RoomBlockPlan, RoomBlueprint, Vec3 } from './types.js';

/**
 * Deterministic warehouse room blueprint generator.
 *
 * Geometry (15 wide X, 11 deep Z, 6 tall Y):
 * - Open wall faces SOUTH (+Z = origin.z + 10) so point_x looks straight in.
 * - North wall (z = +1): 8 Hash-Bucket Chests (B0..B7) for Strings/Integers/Index pointers
 *   arranged cleanly with air headroom and floor zone markers.
 * - West wall (x = +1): META chest + OVERFLOW chest + 2 LIST chests (L0, L1)
 * - East wall (x = +13): 2 HASH barrels (H0, H1) + 2 SET chests (S0, S1)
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

  // 4. Containers (all placed at y = oy + 1 with guaranteed air above at oy + 2)
  // North wall: 8 Hash-Bucket Chests (spaced so no unintended double-chest merges!)
  // Wait: Minecraft merges adjacent single chests unless spaced by 1 block!
  // Spacing them on odd/even alternating tiles OR placing 8 chests on alternating X?
  // With width 15 (interior x=1..13 = 13 tiles):
  // Let's place 4 buckets at dx = 3, 5, 9, 11 on North wall (dz=1) AND 4 buckets at dx = 3, 5, 9, 11 on an inner rack OR
  // Even better: North wall has 6 spaced chests (dx = 2, 4, 6, 8, 10, 12 -> 6 buckets? Or alternating chest / trapped_chest!).
  // WAIT: Regular `chest` and `trapped_chest` NEVER merge with each other, OR spacing by 1 block guarantees 100% single chests!
  // Spacing by 1 block is cleaner AND visually readable with pillars/signs!
  // Let's put 6 North buckets (dx = 2, 4, 6, 8, 10, 12 at dz = 1) + 2 South-flank buckets?
  // Actually 6 + 2 = 8 buckets, OR let's make ROOM_WIDTH = 15 with 6 spaced North buckets + 2 overflow/extra?
  // Wait: Let's check exact coordinates for 8 spaced buckets!
  // North wall (dz = 1): dx = 2, 4, 6, 8, 10, 12 (6 buckets: bucket-0..bucket-5)
  // North-side alcoves or West/East? Wait:
  // West wall (dx = 1):
  //   dz = 2: META chest (yellow zone)
  //   dz = 4: OVERFLOW chest (yellow zone)
  //   dz = 6: LIST-0 chest (lime zone)
  //   dz = 8: LIST-1 chest (lime zone)
  // East wall (dx = 13):
  //   dz = 2: HASH-0 barrel (orange zone)
  //   dz = 4: HASH-1 barrel (orange zone)
  //   dz = 6: SET-0 chest (purple zone)
  //   dz = 8: SET-1 chest (purple zone)
  // That gives:
  //   - 6 Hash-Bucket Chests (bucket-0..bucket-5) -> 6 * 27 = 162 string/integer slots!
  //   - 1 META chest (manifest + directory pointers)
  //   - 1 OVERFLOW chest (large Book & Quill values + bucket overflow)
  //   - 2 LIST chests (L0, L1 -> 54 slots)
  //   - 2 HASH barrels (H0, H1 -> 54 slots, barrels visually distinct!)
  //   - 2 SET chests (S0, S1 -> 54 slots)
  // Every single chest is spaced by >= 1 air block from any other chest -> ZERO accidental double-chest merging!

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
