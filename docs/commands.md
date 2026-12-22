# Redis Command Reference

Redisn't implements a real **RESP2** parser and encoder (`apps/engine/src/resp/codec.ts`) and follows the [CodeCrafters Redis](https://app.codecrafters.io/courses/redis/overview) command progression. Every read and write operation physically dispatches Mineflayer workers to the corresponding Minecraft chests and barrels.

---

## Server & Protocol

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `PING` | `PING [message]` | Returns `+PONG` or echoes `message` |
| `ECHO` | `ECHO message` | Returns bulk string `message` |
| `INFO` | `INFO` | Returns engine version, Minecraft backend, region coords, active workers, key count, and reconstruction count |
| `DBSIZE` | `DBSIZE` | Returns integer count of live (non-expired) keys |

---

## Keys & Expiration

| Command | Syntax | Physical Behavior |
| :--- | :--- | :--- |
| `DEL` | `DEL key [key ...]` | Opens each key's container (and `overflow-0` if linked) and withdraws all matching item slots |
| `EXISTS` | `EXISTS key [key ...]` | Returns count of live keys |
| `KEYS` | `KEYS pattern` | Glob matches (`*`, `?`, `[abc]`) against reconstructed live key directory |
| `TYPE` | `TYPE key` | Returns `string`, `list`, `hash`, `set`, or `none` |
| `EXPIRE` | `EXPIRE key seconds` | Updates `exp` timestamp inside the key's physical item NBT |
| `TTL` / `PTTL` | `TTL key` / `PTTL key` | Returns `-2` (missing), `-1` (no expiry), or remaining seconds / milliseconds |

---

## Strings & Counters

| Command | Syntax | Physical Behavior |
| :--- | :--- | :--- |
| `SET` | `SET key value [EX s \| PX ms] [NX \| XX]` | Stores `paper` (string), `gold_nugget` (integer), or `compass` + `writable_book` (value > 3 KB) |
| `GET` | `GET key` | Physically sends a worker to open `bucket-N` (and `overflow-0` if pointer) and read real NBT |
| `MSET` | `MSET k1 v1 k2 v2 ...` | **Executes writes in parallel across all 3 workers** whenever keys hash to distinct buckets |
| `MGET` | `MGET k1 k2 ...` | Reads keys in parallel across containers |
| `INCR` / `DECR` | `INCR key` / `DECR key` | Atomically reads, increments/decrements integer, updates `gold_nugget` stack count & lore, preserves TTL |

---

## Lists (Stored as `emerald` items in `list-0` / `list-1`)

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `LPUSH` / `RPUSH` | `LPUSH key val [val ...]` | Inserts one Emerald per element at head (`minSeq - 1`) or tail (`maxSeq + 1`) |
| `LPOP` / `RPOP` | `LPOP key [count]` | Physically withdraws lowest-seq or highest-seq Emerald(s) |
| `LRANGE` | `LRANGE key start stop` | Physically inspects the list chest, sorts by `seq`, supports negative indices (`0 -1`) |
| `LLEN` | `LLEN key` | Physically counts live list emeralds for `key` |

---

## Hashes (Stored as `name_tag` items in `hash-0` / `hash-1` Barrels)

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `HSET` | `HSET key field val [field val ...]` | Stores/updates one Name Tag per field in a Hash Barrel; returns count of newly added fields |
| `HGET` | `HGET key field` | Physically inspects the barrel for `field` |
| `HDEL` | `HDEL key field [field ...]` | Withdraws matching field Name Tags |
| `HGETALL` | `HGETALL key` | Returns alternating `[field, value, ...]` array from the barrel |
| `HKEYS` | `HKEYS key` | Returns all field names in the hash |

---

## Sets (Stored as `amethyst_shard` items in `set-0` / `set-1`)

| Command | Syntax | Description |
| :--- | :--- | :--- |
| `SADD` | `SADD key member [member ...]` | Places one Amethyst Shard per unique member; returns newly added count |
| `SREM` | `SREM key member [member ...]` | Withdraws matching member shards |
| `SMEMBERS` | `SMEMBERS key` | Physically reads and returns sorted set members |
| `SISMEMBER` | `SISMEMBER key member` | Returns `1` if present, `0` otherwise |
| `SCARD` | `SCARD key` | Returns set cardinality |

---

## Transactions

| Command | Description |
| :--- | :--- |
| `MULTI` | Begins queueing subsequent commands for the caller's session (`+QUEUED`) |
| `EXEC` | Executes all queued commands sequentially against Minecraft and returns a RESP array of results |
| `DISCARD` | Aborts the queued transaction |

---

## Faithfulness vs. Minecraft Adaptations

* **Faithful to Redis:** RESP2 wire format, `WRONGTYPE` enforcement, `SET` `EX`/`PX`/`NX`/`XX`, `INCR` TTL preservation, `LPUSH` multi-arg head order, `LRANGE` negative indices, `HSET` new-field return count, `MULTI`/`EXEC`/`DISCARD`.
* **Adapted for Minecraft:** Single-chest slot ceiling (27 slots per container), container-level locking instead of single-threaded RAM execution, lazy TTL cleanup on read/reconstruction, and Minecraft chunk persistence instead of RDB/AOF disk files.
