<p align="center">
  <img src="assets/banners/commands.jpg" alt="Commands: a typed SET command sends a piece of paper into a chest" width="100%" />
</p>

# Redis Command Reference

Redisn't implements 210 of the 240 commands of Redis 7.0, over RESP2 and RESP3. Syntax, replies and error messages follow Redis 7.0.15, so the [official documentation](https://redis.io/docs/latest/commands/) applies. This page lists what exists, what does not, and where chests make a difference.

## Supported

| Group | Item in the chest | Commands |
| :--- | :--- | :--- |
| **Strings and counters** | `paper`, or `gold_nugget` for whole numbers | `APPEND`, `DECR`, `DECRBY`, `GET`, `GETDEL`, `GETEX`, `GETRANGE`, `GETSET`, `INCR`, `INCRBY`, `INCRBYFLOAT`, `LCS`, `MGET`, `MSET`, `MSETNX`, `PSETEX`, `SET`, `SETEX`, `SETNX`, `SETRANGE`, `STRLEN`, `SUBSTR` |
| **Bitmaps** | stored as strings | `BITCOUNT`, `BITFIELD`, `BITFIELD_RO`, `BITOP`, `BITPOS`, `GETBIT`, `SETBIT` |
| **HyperLogLog** | stored as strings, byte for byte like Redis | `PFADD`, `PFCOUNT`, `PFMERGE` |
| **Lists** | `emerald` | `BLMOVE`, `BLMPOP`, `BLPOP`, `BRPOP`, `BRPOPLPUSH`, `LINDEX`, `LINSERT`, `LLEN`, `LMOVE`, `LMPOP`, `LPOP`, `LPOS`, `LPUSH`, `LPUSHX`, `LRANGE`, `LREM`, `LSET`, `LTRIM`, `RPOP`, `RPOPLPUSH`, `RPUSH`, `RPUSHX` |
| **Hashes** | `name_tag` | `HDEL`, `HEXISTS`, `HGET`, `HGETALL`, `HINCRBY`, `HINCRBYFLOAT`, `HKEYS`, `HLEN`, `HMGET`, `HMSET`, `HRANDFIELD`, `HSCAN`, `HSET`, `HSETNX`, `HSTRLEN`, `HVALS` |
| **Sets** | `amethyst_shard` | `SADD`, `SCARD`, `SDIFF`, `SDIFFSTORE`, `SINTER`, `SINTERCARD`, `SINTERSTORE`, `SISMEMBER`, `SMEMBERS`, `SMISMEMBER`, `SMOVE`, `SPOP`, `SRANDMEMBER`, `SREM`, `SSCAN`, `SUNION`, `SUNIONSTORE` |
| **Sorted sets** | `experience_bottle` | `BZMPOP`, `BZPOPMAX`, `BZPOPMIN`, `ZADD`, `ZCARD`, `ZCOUNT`, `ZDIFF`, `ZDIFFSTORE`, `ZINCRBY`, `ZINTER`, `ZINTERCARD`, `ZINTERSTORE`, `ZLEXCOUNT`, `ZMPOP`, `ZMSCORE`, `ZPOPMAX`, `ZPOPMIN`, `ZRANDMEMBER`, `ZRANGE`, `ZRANGEBYLEX`, `ZRANGEBYSCORE`, `ZRANGESTORE`, `ZRANK`, `ZREM`, `ZREMRANGEBYLEX`, `ZREMRANGEBYRANK`, `ZREMRANGEBYSCORE`, `ZREVRANGE`, `ZREVRANGEBYLEX`, `ZREVRANGEBYSCORE`, `ZREVRANK`, `ZSCAN`, `ZSCORE`, `ZUNION`, `ZUNIONSTORE` |
| **Geo** | stored as sorted sets | `GEOADD`, `GEODIST`, `GEOHASH`, `GEOPOS`, `GEORADIUS`, `GEORADIUSBYMEMBER`, `GEORADIUSBYMEMBER_RO`, `GEORADIUS_RO`, `GEOSEARCH`, `GEOSEARCHSTORE` |
| **Streams** | `echo_shard` | `XACK`, `XADD`, `XAUTOCLAIM`, `XCLAIM`, `XDEL`, `XGROUP`, `XINFO`, `XLEN`, `XPENDING`, `XRANGE`, `XREAD`, `XREADGROUP`, `XREVRANGE`, `XSETID`, `XTRIM` |
| **Keys and expiry** |  | `COPY`, `DEL`, `EXISTS`, `EXPIRE`, `EXPIREAT`, `EXPIRETIME`, `KEYS`, `MOVE`, `OBJECT`, `PERSIST`, `PEXPIRE`, `PEXPIREAT`, `PEXPIRETIME`, `PTTL`, `RANDOMKEY`, `RENAME`, `RENAMENX`, `SCAN`, `SORT`, `SORT_RO`, `TOUCH`, `TTL`, `TYPE`, `UNLINK`, `WAIT` |
| **Transactions** |  | `DISCARD`, `EXEC`, `MULTI`, `UNWATCH`, `WATCH` |
| **Scripting** |  | `EVAL`, `EVALSHA`, `EVALSHA_RO`, `EVAL_RO`, `SCRIPT`, `FUNCTION` (LIST and FLUSH only) |
| **Pub/Sub** |  | `PSUBSCRIBE`, `PUBLISH`, `PUBSUB`, `PUNSUBSCRIBE`, `SUBSCRIBE`, `UNSUBSCRIBE` |
| **Connection and server** |  | `AUTH`, `BGSAVE`, `CLIENT`, `COMMAND`, `CONFIG`, `DBSIZE`, `ECHO`, `FLUSHALL`, `FLUSHDB`, `HELLO`, `INFO`, `LASTSAVE`, `MEMORY` (USAGE only), `MONITOR`, `PING`, `QUIT`, `RESET`, `ROLE`, `SAVE`, `SELECT`, `TIME` |

Blocking commands really block, `WATCH` really watches, and Lua scripts run in an interpreter written for this project (Lua 5.1, with `cjson`, `cmsgpack`, `struct` and `bit`).

## Not supported

| Missing | Why it matters |
| :--- | :--- |
| `DUMP`, `RESTORE`, `MIGRATE` | No RDB format, so keys cannot be moved to or from another Redis this way |
| `FCALL`, `FUNCTION LOAD` | Redis Functions. Use `EVAL` |
| Databases other than 0, `SWAPDB` | `SELECT 0` works, `SELECT 1` is an error |
| Keyspace notifications | `CONFIG SET notify-keyspace-events` is refused |
| Client-side caching (`CLIENT TRACKING`), `CLIENT PAUSE` | |
| `SSUBSCRIBE`, `SPUBLISH`, `SUNSUBSCRIBE` | Sharded pub/sub belongs to clusters |
| Replication, cluster, modules, `ACL`, `SLOWLOG`, `LATENCY`, `DEBUG`, `SHUTDOWN` | Server administration |

## Where chests make a difference

* **Speed.** A bot walks to a chest for every command that touches data. See the numbers in the [README](../README.md#honest-numbers--trade-offs).
* **Room.** A room is full after a few thousand items. Writes then fail with an `OOM` error, as in a Redis that has reached `maxmemory`. Nothing is evicted.
* **Size.** One string, field or element can be up to 256 KB.
* **Scripts** are stopped after 1 second, or when they use too much memory, and nothing they did is kept. Redis would keep them running and answer `BUSY`.
* **Replies** above about 32 MB are refused, and `SRANDMEMBER`, `HRANDFIELD` and `ZRANDMEMBER` return at most 100,000 repeated members. Redis would try.
* **`OBJECT ENCODING`** tells what Redis would use for a fresh value. A short string that was changed by `APPEND` or `SETRANGE` says `embstr` or `int` where Redis says `raw`.
* **`OBJECT IDLETIME`** is always 0, because chests do not record when they were last opened.

## What happens in the room

1. The engine locks the keys and chests a command needs. Transactions and scripts get all of theirs before anything is written.
2. Bots open those chests and read the items.
3. The command runs on what they read.
4. If more than one item changes, a bot first puts a book with the full plan into the journal barrel. That is the moment the command counts.
5. Bots move the items, and the book is taken out again. After a crash, any book still in the barrel is carried out to the end.
