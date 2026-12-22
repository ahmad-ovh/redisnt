# Redisn't System Architecture

This document details how Redisn't stores authoritative Redis data physically inside a Vanilla/PaperMC 1.20.4 world without plugins or mods, coordinates concurrent Mineflayer workers, and reconstructs full database state after an engine restart.

---

## 1. Warehouse Room Geometry & Open-Wall Design

Every visitor database is allocated an isolated `15 × 11 × 6` block warehouse on a spaced world grid (`MC_REGION_SPACING=80`, `view-distance=4`) so neighboring databases never visually or logically collide.

```text
          NORTH WALL (z = 0, solid)
  +-----------------------------------------+
  |   [B0]  [B1]  [B2]  [B3]  [B4]  [B5]    |  <- Cyan zone: 6 Hash-Bucket Chests
  |                                         |
  | [META]                          [H0]    |  <- West: Yellow (Meta/Overflow) & Lime (Lists)
  | [OVFL]       WIDE OPEN FLOOR    [H1]    |  <- East: Orange (Hash Barrels) & Purple (Sets)
  | [L0]        (3 Workers Move)    [S0]    |
  | [L1]                            [S1]    |
  + - - - - - - - - - - - - - - - - - - - - +
         SOUTH WALL (OPEN FOR VIEWING)
                      ^
                      |
                 [ point_x ]  (Registered Camera Position)
```

* **No unintended double-chest merges:** Every container is spaced by at least 1 air block from adjacent chests, guaranteeing deterministic 27-slot single chests and barrels.
* **Guaranteed opening clearance:** Every container sits at `y = origin.y + 1` with open air directly above it (`y = origin.y + 2`), preventing vanilla's opaque-block lid obstruction.
* **Open ceiling:** The warehouse omits a solid roof so both **`point_x`** (front open-wall view) and **Top-Down Blueprint View** see every container and worker clearly.

---

## 2. Physical Item & NBT Record Encoding

All records are encoded into standard **Vanilla Minecraft 1.20.4 NBT** (`display.Name`, `display.Lore`, and `pages` for Book & Quill overflow) in `apps/engine/src/storage/itemCodec.ts`:

1. **Human-readable header lines** appear first in item `Lore` (type, key, value preview, optional ISO TTL) so inspecting a chest inside the Minecraft client is immediately legible.
2. **Authoritative payload lines** follow with the prefix `R1:` containing Base64-encoded JSON chunks (`200` chars per lore line) holding:
   ```json
   {
     "v": 1,
     "kind": "string | overflow_ptr | overflow_book | list_elem | hash_field | set_member | meta",
     "key": "username",
     "type": "string",
     "value": "Ahmad",
     "exp": null,
     "rev": 4
   }
   ```
3. **Large-value overflow (> 3,072 bytes):** When a string exceeds safe lore size, the engine writes a `writable_book` (`pages` NBT list) into `overflow-0` and places a `compass` pointer inside the key's hash-bucket chest pointing to `{ ptrContainerId: "overflow-0", ptrSlot }`.

---

## 3. Deterministic Partitioning & Zero Dual-Write Desync

* **Strings & Integers:** `bucketIndex = fnv1a32(key) % 6` → `bucket-0..5`.
* **Lists:** `fnv1a32(key) % 2` → `list-0..1` (`emerald` items carrying monotonic `seq` IDs so `LPUSH` and `RPUSH` are both `O(1)` slot writes without shifting slots!).
* **Hashes:** `fnv1a32(key) % 2` → `hash-0..1` (**Barrels** holding `name_tag` items per field).
* **Sets:** `fnv1a32(key) % 2` → `set-0..1` (`amethyst_shard` items, enforcing uniqueness inside the container lock).
* **Database Manifest:** `meta-0` holds a `filled_map` containing `dbId`, `regionIndex`, `createdAt`, `expiresAt`, and `schemaVersion`.

Because keys map deterministically to their container without duplicating indexes in a separate mutable chest, single-key writes avoid dual-write crash desynchronization and multi-key commands (`MSET`) naturally fan out across chests in parallel.

---

## 4. Two-Phase Physical Container Mutation

Vanilla and PaperMC 1.20.4 reject `ServerboundSetCreativeModeSlotPacket` while a chest window is open. Redisn't therefore uses a clean, zero-litter two-phase transfer under a per-container mutex lock:

1. **Phase 1 (Inspect):** Worker navigates to `standPos`, opens container, reads all 27 real slots from the server, computes exact `SlotMutation`s (`put` / `clear`), and closes the container.
2. **Phase 2 (Stage in Creative):** With the chest closed, the worker materializes all `put` items into player inventory slots `9..35` (which map deterministically to window slots `27..53` inside any 27-slot chest/barrel).
3. **Phase 3 (Transfer & Verify):** Worker re-opens the container, performs real vanilla `clickWindow` transfers into exact target chest slots `0..26` (capturing replaced/cleared items into player trash slots rather than dropping litter on the floor), reads back `container.slots[0..26]` to verify persistence, closes the container, and clears its player staging slots.

---

## 5. Worker Pooling & Self-OP Lifecycle

* A bounded global pool (`redisnt_1` … `redisnt_N`) prevents unbounded bot growth across many visitors.
* Active databases lease `MC_WORKERS_PER_DB` (default `3`) workers.
* Only `MC_SEED_OP_USER` (`redisnt_1`) needs initial operator status in `ops.json`. When additional pool workers join for the first time, an online OP worker runs `/op <username>` once.
* Idle workers automatically disconnect after `MC_WORKER_IDLE_MS` (default 5 minutes) and reconnect on demand when the visitor sends another command.

---

## 6. Cold Restart Reconstruction

When `apps/engine` restarts from a completely empty process:
1. All in-memory key directories are empty.
2. Calling `POST /api/databases/recover` (with `{ "regionIndex": 0 }`) or clicking **Reconstruct** dispatches the 3 workers in parallel across all 14 containers in the room.
3. Each container is physically opened and decoded directly from Minecraft item NBT:
   * `meta-0` restores the database manifest and expiry timestamp.
   * `overflow-0` + `bucket-0..5` restore all strings, integers, TTLs, and overflow book links.
   * `list-0..1`, `hash-0..1`, and `set-0..1` rebuild all collections with exact ordering and field mappings.
4. Expired records are automatically ignored during reconstruction.
