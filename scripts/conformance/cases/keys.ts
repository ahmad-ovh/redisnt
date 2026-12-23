import { family, scenario } from '../lib/scenario.js';

export default family('keys', [
  scenario(
    'DEL UNLINK EXISTS TOUCH TYPE',
    `
    MSET a 1 b 2
    RPUSH l x
    HSET h f v
    SADD s m
    ZADD z 1 m
    XADD x 1-1 f v
    TYPE a
    TYPE l
    TYPE h
    TYPE s
    TYPE z
    TYPE x
    TYPE missing
    EXISTS a a missing l
    TOUCH a missing l
    DBSIZE
    DEL a a missing
    UNLINK l h missing
    DBSIZE
    DEL
    EXISTS
    TYPE
    TYPE a b
    DBSIZE x
    FLUSHDB
    DBSIZE
    FLUSHALL ASYNC
    FLUSHALL SYNC
    FLUSHALL BOGUS
    FLUSHDB SYNC ASYNC
  `
  ),
  scenario(
    'RENAME RENAMENX COPY MOVE',
    `
    SET a 1 EX 1000
    SET b 2
    RENAME a b
    GET b
    TTL b
    EXISTS a
    RENAME missing x
    RENAMENX missing x
    RENAME b b
    RENAMENX b b
    SET c 3
    RENAMENX b c
    RENAMENX b d
    TTL d
    COPY d e
    TTL e
    COPY d e
    COPY d c REPLACE
    GET c
    COPY missing q
    COPY d d
    COPY d f DB 99
    COPY d f DB abc
    COPY d f BOGUS
    RPUSH l a b c
    COPY l l2
    RPUSH l d
    LRANGE l2 0 -1
    RENAME a
    COPY a
    MOVE d 0
    MOVE missing 1
    MOVE d 99
    MOVE d abc
  `
  ),
  scenario(
    'KEYS patterns',
    String.raw`
    MSET hello 1 hallo 1 hxllo 1 hllo 1 heeeello 1 "h*llo" 1 "a[b" 1 key:1 1 key:2 1 KEY:3 1
    KEYS *
    KEYS h?llo
    KEYS h*llo
    KEYS h[ae]llo
    KEYS h[^e]llo
    KEYS h[a-e]llo
    KEYS h[e-a]llo
    KEYS "h\\*llo"
    KEYS "a\\[b"
    KEYS key:*
    KEYS key:[0-9]
    KEYS "[a"
    KEYS "h[]llo"
    KEYS ""
    KEYS nomatch
    KEYS **
    KEYS
    KEYS a b
  `
  ),
  scenario(
    'EXPIRE conditions and edge values',
    `
    SET k v
    TTL k
    PTTL k
    EXPIRETIME k
    PEXPIRETIME k
    TTL missing
    PTTL missing
    EXPIRETIME missing
    PEXPIRETIME missing
    EXPIRE k 100 XX
    EXPIRE k 100 GT
    EXPIRE k 100 LT
    TTL k
    EXPIRE k 200 NX
    EXPIRE k 200 GT
    TTL k
    EXPIRE k 100 GT
    EXPIRE k 50 LT
    TTL k
    EXPIRE k 500 XX
    TTL k
    EXPIRE k 100 NX XX
    EXPIRE k 100 GT LT
    EXPIRE k 100 NX GT
    EXPIRE k 600 XX GT
    TTL k
    EXPIRE k 100 BOGUS
    EXPIRE k abc
    EXPIRE k 1.5
    EXPIRE k 9223372036854775807
    EXPIRE k -9223372036854775808
    PEXPIRE k 9223372036854775807
    EXPIREAT k 9223372036854775807
    PEXPIREAT k 9223372036854775807
    PERSIST k
    PERSIST k
    PERSIST missing
    EXPIRE missing 100
    EXPIREAT k 4102444800
    EXPIRETIME k
    PEXPIREAT k 4102444800123
    PEXPIRETIME k
    EXPIRE k 0
    EXISTS k
    SET k v
    EXPIRE k -1
    EXISTS k
    SET k v
    EXPIREAT k 1
    EXISTS k
    SET k v
    PEXPIREAT k -5
    EXISTS k
    EXPIRE k
    EXPIRE
    TTL
    PERSIST
  `
  ),
  scenario(
    'keys disappear when they expire',
    `
    SET s v PX 60
    RPUSH l a
    PEXPIRE l 60
    HSET h f v
    PEXPIRE h 60
    SET stays v
    sleep 150
    GET s
    LLEN l
    TYPE h
    KEYS *
    DBSIZE
    TTL s
    RPUSH l b
    LRANGE l 0 -1
    TTL l
    INCR s
  `
  ),
  scenario(
    'OBJECT and encodings',
    `
    SET int 12345
    OBJECT ENCODING int
    SET short hello
    OBJECT ENCODING short
    SET long "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    OBJECT ENCODING long
    SET 44 "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    OBJECT ENCODING 44
    APPEND short x
    OBJECT ENCODING short
    SET big 9223372036854775808
    OBJECT ENCODING big
    SADD ints 1 2 3
    OBJECT ENCODING ints
    SADD ints x
    OBJECT ENCODING ints
    SADD bigints 1
    @512 SADD bigints {i}
    OBJECT ENCODING bigints
    SADD bigints 1000
    OBJECT ENCODING bigints
    HSET h f v
    OBJECT ENCODING h
    @130 HSET h f{i} v
    OBJECT ENCODING h
    HSET hv f "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    OBJECT ENCODING hv
    ZADD z 1 a
    OBJECT ENCODING z
    @129 ZADD z {i} m{i}
    OBJECT ENCODING z
    RPUSH l a
    OBJECT ENCODING l
    XADD x 1-1 f v
    OBJECT ENCODING x
    OBJECT ENCODING missing
    OBJECT REFCOUNT short
    OBJECT REFCOUNT missing
    OBJECT IDLETIME short
    OBJECT IDLETIME missing
    OBJECT FREQ short
    OBJECT HELP
    OBJECT BOGUS k
    OBJECT ENCODING
    OBJECT
  `
  ),
  scenario(
    'RANDOMKEY',
    `
    RANDOMKEY
    SET only v
    RANDOMKEY
    RANDOMKEY x
  `
  ),
  scenario(
    'DUMP and RESTORE',
    String.raw`
    DUMP missing
    SET k v
    DUMP k
    RESTORE r 0 garbage
    RESTORE k 0 garbage
    RESTORE r -1 garbage
    RESTORE r abc garbage
    RESTORE r 0 "\x00\x01v\x0a\x00\x00\x00\x00\x00\x00\x00\x00\x00"
    RESTORE r 0
    DUMP
  `
  )
]);
