<p align="center">
  <img src="assets/banners/architecture.jpg" alt="Architecture: items rise from four open chests into a glass cube" width="100%" />
</p>

# System Architecture

Redisn't treats a Vanilla/PaperMC 1.20.4 world as a physical disk drive. No plugins, no mods, and no hidden external database — every record lives inside real Minecraft chests and barrels, operated by Creative-mode Mineflayer workers.

---

## 1. The Open-Wall Warehouse Blueprint

Every visitor session gets its own isolated `15 × 11 × 6` warehouse on a spaced coordinate grid (`MC_REGION_SPACING=80`, `view-distance=4`) so neighboring databases never collide visually or logically.

```text
          NORTH WALL (z = 0, solid)
  +-----------------------------------------+
  |   [B0]  [B1]  [B2]  [B3]  [B4]  [B5]    |  <- Cyan: 6 Hash-Bucket Chests
  |                                         |
  | [META]                          [H0]    |  <- West: Meta / Overflow / Lists
  | [OVFL]       WIDE OPEN FLOOR    [H1]    |  <- East: Hash Barrels / Sets
  | [L0]      (Steve · Kai · Ari)   [S0]    |
  | [L1]                            [S1]    |
  + - - - - - - - - - - - - - - - - - - - - +
         SOUTH WALL (OPEN FOR VIEWING)
                      ^
                      |
                 [ point_x ]  (Registered Camera Pose)
```

* **Zero accidental double chests:** Every chest is spaced by at least 1 air block from neighbors so every container stays a predictable 27-slot single chest or barrel.
* **Shelves:** The newer types live in barrels above head height: two for streams on the west wall, two for sorted sets on the east wall, and the journal in the middle of the north wall.
* **Unique standing tiles:** All 14 floor containers have distinct standing tiles (`meta-0` and `hash-0` offset inward from corner buckets) so workers never fight over a shared corner tile.
* **Open ceiling & South wall:** Both the registered **`point_x`** front view and the **Top-Down** camera see directly into the entire room.

---

## 2. Physical Item & Vanilla NBT Encoding

<p align="center">
  <img src="assets/storage-chests.jpg" alt="Open Minecraft chest and wooden barrel displaying paper, gold nuggets, emerald, name tag, and amethyst shard" width="760" />
</p>

All records are encoded into standard **Vanilla 1.20.4 NBT** (`display.Name`, `display.Lore`, and `pages` for Book & Quill overflow) in [`apps/engine/src/storage/itemCodec.ts`](../apps/engine/src/storage/itemCodec.ts):

1. **Human-readable tooltip lines first** — open any chest in Minecraft and hover over an item to immediately read its Redis type, key, value preview, and TTL.
2. **Authoritative Base64 payload lines (`R1:...`)** — split cleanly into 200-character lore lines containing the lossless JSON record envelope (`v`, `kind`, `key`, `type`, `value`, `field`, `seq`, `exp`, `rev`, `ptr`).
3. **Large-value overflow (> 3,072 bytes)** — values above 3 KB write into `overflow-0` as a `writable_book` (`pages` NBT list) while leaving a `compass` pointer in the key's hash bucket. A book holds 100 pages of 1,024 characters and Minecraft silently cuts the rest, so longer values continue in a tag of our own on the same item.
4. **Bundles**: a key with up to 16 elements has one item per element. Bigger keys pack up to 64 elements into each item, so a hash with 600 fields is ten name tags and not 600.
5. **Shulker boxes**: once a chest has 12 loose items, new ones go into shulker boxes inside it, 27 to a box. A chest is kept below 1 MB, because Minecraft cannot send a fuller one to a client.

### Deterministic Partitioning (Zero Dual-Write Desync)
* **Strings & Integers:** `fnv1a32(key) % 6` → `bucket-0..5`
* **Lists:** `fnv1a32(key) % 2` → `list-0..1` (`emerald` items carrying monotonic `seq` IDs so both `LPUSH` and `RPUSH` are `O(1)` slot writes without shifting existing slots)
* **Hashes:** `fnv1a32(key) % 2` → `hash-0..1` (**Barrels** holding `name_tag` items per field)
* **Sets:** `fnv1a32(key) % 2` → `set-0..1` (`amethyst_shard` items enforcing uniqueness under lock)
* **Sorted sets and geo:** `fnv1a32(key) % 2` → `zset-0..1` (`experience_bottle`)
* **Streams:** `fnv1a32(key) % 2` → `stream-0..1` (`echo_shard`)
* **Manifest:** `meta-0` holds a `filled_map` storing `dbId`, `regionIndex`, timestamps, and schema version

---

## 3. Collision-Free Walking & Two-Phase Physical Transfers

<p align="center">
  <img src="assets/workers-warehouse.jpg" alt="Three Minecraft workers walking along separate stone aisles toward chests and barrels in parallel" width="760" />
</p>

### Two-Stage Construction (Zero Falling)
1. **Stage 1 (Floor First in Creative Flight):** Workers enable Creative flight (`startFlying`) and glide smoothly overhead while laying the entire solid `15 × 11` floor first.
2. **Stage 2 (Solid Touchdown & Walk):** Once the floor is solid, all 3 workers land and physically walk across the room to build the 3 walls, sea lanterns, and all 19 containers.

### Real Walking & Peer Avoidance
Once inside the room, workers **never teleport**:
* An **A\* floor grid router** plans paths around the 14 floor containers while penalizing tiles occupied or reserved by peers.
* A direct **Minecraft WASD steering controller** (`forward` + `sprint` + `look`) walks workers at genuine Minecraft speed, broadcasting 20 Hz updates to the 3D frontend and keeping bots safely inside the open South rim.
* After finishing a command, idle workers stroll back to 3 evenly spaced center-floor rest bays so aisles stay unobstructed.

### Two-Phase Container Mutation (Vanilla Protocol Safe)
Vanilla and PaperMC 1.20.4 ignore `ServerboundSetCreativeModeSlotPacket` while a chest window is open. Under a per-container exclusive mutex lock, Redisn't runs a clean zero-litter two-phase transfer:

```mermaid
sequenceDiagram
    participant E as Engine Lock Manager
    participant W as Mineflayer Worker
    participant M as PaperMC 1.20.4

    E->>W: Acquire per-container mutex
    W->>M: Walk via A* WASD to container stand tile
    W->>M: Phase 1: openContainer -> read all 27 real slots
    W->>M: closeContainer (return to player inventory menu)
    W->>M: Phase 2: setInventorySlot(9..35, encoded NBT items)
    W->>M: Phase 3: openContainer -> vanilla clickWindow transfers
    W->>M: Read back 27 slots -> verify -> closeContainer
    W->>E: Release lock & stream real slot snapshot
```

---

## 4. Transactions and the Journal

Every command is a transaction, and so are `MULTI` blocks and Lua scripts ([`transaction.ts`](../apps/engine/src/redis/transaction.ts)):

1. **Lock.** The keys and chests it needs, shared for reading and exclusive for writing. Locks are held until the end, so the result is always as if commands had run one after another.
2. **Read.** Bots open those chests. The data always comes from the items. The engine only remembers where things are.
3. **Run.** The command body runs without interruption on what was read. If it turns out to need another key, it is dropped, that key is fetched too, and it starts again. Nothing has been written yet, so nobody can tell.
4. **Commit.** If one item changes, that move is the commit. If several change, a bot first puts a `written_book` with the complete new contents into the journal barrel.
5. **Write.** Bots move the items, check that they arrived, and take the book out.

If the engine dies before the book is in the barrel, nothing happened. If it dies later, the next start finds the book and finishes the job. [`crash.test.ts`](../apps/engine/src/redis/crash.test.ts) kills the engine at every single item move and checks this.

What the journal cannot help with is losing the items themselves. Take one out of a chest and that data is gone. If the Minecraft server itself crashes, everything since its last world save is lost, like a Redis that only takes snapshots.

---

## 5. Cold Restart Reconstruction

<p align="center">
  <img src="assets/cold-recovery.jpg" alt="Open Minecraft chests and barrel reconstructing database state from scratch" width="760" />
</p>

The Node.js in-memory key directory is strictly an ephemeral runtime index:
1. Kill `apps/engine` and start a fresh process with zero memory.
2. Call `POST /api/databases/recover` (or click `⋯ → Reconstruct from Minecraft`).
3. All 3 leased workers fan out in parallel across all 19 containers, finish any commit the journal still holds, read the `filled_map` manifest in `meta-0`, decode every item NBT record, drop expired TTLs, link any `compass → writable_book` overflow pairs, and rebuild 100% of the database directly from the Minecraft world.
