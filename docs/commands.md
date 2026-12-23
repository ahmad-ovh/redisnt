<p align="center">
  <img src="assets/banners/commands.jpg" alt="Commands: a typed SET command sends a piece of paper into a chest" width="100%" />
</p>

# Redis Command Reference

Redisn't speaks real **RESP2** (`apps/engine/src/resp/codec.ts`) — whether you type in the web **CLI**, use the plain-English **Simple** dock, or connect `redis-cli` straight to local port `6379`. Every read and write physically dispatches Mineflayer workers to the corresponding Minecraft chest or barrel.

---

## Server & Protocol

| Command | Syntax | What Happens |
| :--- | :--- | :--- |
| `PING` | `PING [message]` | Returns `+PONG` or echoes `message` |
| `ECHO` | `ECHO message` | Returns bulk string `message` |
| `INFO` | `INFO` | Returns engine version, PaperMC backend, region coords, live workers, keyspace & cold reconstruction count |
| `DBSIZE` | `DBSIZE` | Returns number of live (non-expired) keys |

---

## Keys & Expiration

| Command | Syntax | Physical Minecraft Behavior |
| :--- | :--- | :--- |
| `DEL` | `DEL key [key ...]` | Worker walks to the key's container (and `overflow-0` if linked) and withdraws all matching slots |
| `EXISTS` | `EXISTS key [key ...]` | Returns count of live keys |
| `KEYS` | `KEYS pattern` | Glob matches (`*`, `?`, `[abc]`) against the reconstructed key directory |
| `TYPE` | `TYPE key` | Returns `string`, `list`, `hash`, `set`, or `none` |
| `EXPIRE` | `EXPIRE key seconds` | Updates the `exp` timestamp physically inside the item's NBT lore |
| `TTL` / `PTTL` | `TTL key` / `PTTL key` | Returns `-2` (missing), `-1` (no expiry), or remaining seconds / milliseconds |

---

## Strings & Counters (`paper`, `gold_nugget`, or `writable_book`)

| Command | Syntax | Physical Minecraft Behavior |
| :--- | :--- | :--- |
| `SET` | `SET key value [EX s \| PX ms] [NX \| XX]` | Stores `paper` (string), `gold_nugget` (integer), or `compass` + `writable_book` (> 3 KB overflow) |
| `GET` | `GET key` | Physically sends a worker to open `bucket-N` (and `overflow-0` if linked) and read the item NBT |
| `MSET` | `MSET k1 v1 k2 v2 ...` | **Fans writes out in parallel across all 3 workers** whenever keys hash to different chests |
| `MGET` | `MGET k1 k2 ...` | Reads keys in parallel across containers |
| `INCR` / `DECR` | `INCR key` / `DECR key` | Atomically updates the integer and physically grows/shrinks the `gold_nugget` stack count (preserving TTL) |

---

## Lists (`emerald` items in `list-0` / `list-1`)

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `LPUSH` / `RPUSH` | `LPUSH key val [val ...]` | Inserts one Emerald per value at head (`minSeq - 1`) or tail (`maxSeq + 1`) |
| `LPOP` / `RPOP` | `LPOP key [count]` | Physically withdraws lowest-seq or highest-seq Emerald(s) |
| `LRANGE` | `LRANGE key start stop` | Physically inspects the list chest, sorts by `seq`, supports negative indices (`0 -1`) |
| `LLEN` | `LLEN key` | Physically counts live list emeralds for `key` |

---

## Hashes (`name_tag` items inside `hash-0` / `hash-1` Barrels)

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `HSET` | `HSET key field val [field val ...]` | Stores or updates one Name Tag per field inside a wooden Hash Barrel; returns newly added count |
| `HGET` | `HGET key field` | Physically opens the barrel and reads `field` |
| `HDEL` | `HDEL key field [field ...]` | Withdraws matching field Name Tags |
| `HGETALL` | `HGETALL key` | Returns alternating `[field, value, ...]` pairs straight from the barrel |
| `HKEYS` | `HKEYS key` | Returns all field names stored for `key` |

---

## Sets (`amethyst_shard` items in `set-0` / `set-1`)

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `SADD` | `SADD key member [member ...]` | Places one Amethyst Shard per unique member; ignores duplicates |
| `SREM` | `SREM key member [member ...]` | Withdraws matching shards |
| `SMEMBERS` | `SMEMBERS key` | Physically reads and returns sorted set members |
| `SISMEMBER` | `SISMEMBER key member` | Returns `1` if present, `0` otherwise |
| `SCARD` | `SCARD key` | Returns unique member count |

---

## Transactions

| Command | Description |
| :--- | :--- |
| `MULTI` | Enters transaction queueing mode (`+QUEUED` for subsequent commands) |
| `EXEC` | Runs all queued commands sequentially against Minecraft and returns a RESP array of results |
| `DISCARD` | Cancels the queued transaction |

---

## Faithful Redis vs. Minecraft Reality

* **Faithful to Redis:** RESP2 wire encoding, `WRONGTYPE` errors, `SET` `EX`/`PX`/`NX`/`XX`, `INCR` TTL preservation, `LPUSH` multi-arg ordering, `LRANGE` negative ranges, `HSET` new-field counts, `MULTI`/`EXEC`/`DISCARD`.
* **Adapted for Minecraft:** 27-slot ceiling per standard chest/barrel, per-container mutex locking instead of single-threaded RAM execution, lazy TTL cleanup on read/recovery, and Minecraft region `.mca` persistence instead of RDB/AOF files.
