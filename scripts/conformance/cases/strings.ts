import { family, scenario } from '../lib/scenario.js';

export default family('strings', [
  scenario(
    'SET and GET round trip any bytes',
    String.raw`
    SET k "\x00\x01\xff\r\n"
    GET k
    STRLEN k
    SET k ""
    GET k
    STRLEN k
    EXISTS k
    GET missing
    SET "" emptykey
    GET ""
    SET k "żółć"
    GET k
    STRLEN k
    set k lower
    gEt k
  `
  ),
  scenario(
    'SET options and their conflicts',
    `
    SET k v NX
    SET k w NX
    GET k
    SET k w XX
    SET missing w XX
    EXISTS missing
    SET k v NX XX
    SET k v XX NX
    SET k new GET
    SET missing2 v GET
    SET missing2 other NX GET
    GET missing2
    SET missing3 v XX GET
    SET k v EX 100
    TTL k
    SET k v KEEPTTL
    TTL k
    SET k v
    TTL k
    SET k v PX 100000 GET
    PTTL k
    SET k v EXAT 4102444800
    EXPIRETIME k
    SET k v PXAT 4102444800123
    PEXPIRETIME k
    SET k v EXAT 1
    EXISTS k
    SET k v EX 10 PX 10
    SET k v EX 10 KEEPTTL
    SET k v KEEPTTL EX 10
    SET k v EX 0
    SET k v EX -1
    SET k v PX 0
    SET k v EX abc
    SET k v EX 1.5
    SET k v EX
    SET k v EX 9223372036854775807
    SET k v PX 9223372036854775807
    SET k v EX 9223372036854775808
    SET k v BOGUS
    SET k v get nx ex 100
    SET k
    SET
    GET
    GET a b
  `
  ),
  scenario(
    'SET GET on another type fails without writing',
    `
    RPUSH l a
    SET l v GET
    TYPE l
    SET l v NX GET
    SET l v
    TYPE l
  `
  ),
  scenario(
    'SETNX SETEX PSETEX GETSET GETDEL',
    `
    SETNX k a
    SETNX k b
    GET k
    SETEX k 100 v
    TTL k
    SETEX k 0 v
    SETEX k -1 v
    SETEX k x v
    SETEX k 9223372036854775807 v
    PSETEX k 100000 v
    PTTL k
    PSETEX k 0 v
    GETSET k new
    TTL k
    GETSET none v
    GETDEL none
    GETDEL none
    GETDEL k
    RPUSH l a
    GETSET l v
    GETDEL l
    SETNX l v
    SETNX k
    GETSET k
    GETDEL
    SETEX k 10
  `
  ),
  scenario(
    'GETEX',
    `
    SET k v
    GETEX k
    TTL k
    GETEX k EX 100
    TTL k
    GETEX k
    TTL k
    GETEX k PERSIST
    TTL k
    GETEX k PX 100000
    PTTL k
    GETEX k EXAT 4102444800
    EXPIRETIME k
    GETEX k PXAT 4102444800001
    PEXPIRETIME k
    GETEX k EX 0
    GETEX k EX -5
    GETEX k EX abc
    GETEX k EX 10 PERSIST
    GETEX k PERSIST EX 10
    GETEX k EX 10 PX 10
    GETEX k KEEPTTL
    GETEX k NX
    GETEX k EXAT 1
    EXISTS k
    GETEX missing EX 10
    RPUSH l a
    GETEX l
  `
  ),
  scenario(
    'MSET MGET MSETNX',
    `
    MSET a 1 b 2 c 3
    MGET a b c missing a
    MSET a 1 a 2
    GET a
    MSETNX a 9 z 9
    EXISTS z
    MSETNX y 1 z 2
    MGET y z
    RPUSH l x
    MGET a l b
    MSET l now-a-string
    GET l
    MSET a
    MSET a 1 b
    MSET
    MGET
    MSETNX a
    MSETNX a 1 b
    SET a v EX 100
    MSET a 1
    TTL a
  `
  ),
  scenario(
    'INCR family limits',
    `
    INCR n
    INCRBY n 41
    DECR n
    DECRBY n 100
    GET n
    SET n 9223372036854775807
    INCR n
    INCRBY n 1
    DECR n
    INCRBY n 2
    SET n -9223372036854775808
    DECR n
    DECRBY n 1
    INCR n
    DECRBY n -9223372036854775808
    INCRBY n -9223372036854775808
    INCRBY n 9223372036854775808
    SET n 9223372036854775808
    INCR n
    SET n " 1"
    INCR n
    SET n "1 "
    INCR n
    SET n 01
    INCR n
    SET n +1
    INCR n
    SET n -0
    INCR n
    SET n ""
    INCR n
    SET n 1.0
    INCR n
    SET n "1\\x00"
    INCR n
    INCRBY n abc
    INCRBY n 1.5
    INCRBY n ""
    INCRBY n
    INCR
    RPUSH l 1
    INCR l
    DECRBY l 1
    SET t 5 EX 100
    INCR t
    TTL t
  `
  ),
  scenario(
    'INCRBYFLOAT formatting',
    `
    INCRBYFLOAT f 0.1
    INCRBYFLOAT f 0.2
    INCRBYFLOAT f -0.3
    SET f 3
    INCRBYFLOAT f 1.5
    INCRBYFLOAT f 1.5
    INCRBYFLOAT f 5.0e3
    INCRBYFLOAT f 1e17
    INCRBYFLOAT f 0.1
    SET f 10.50
    INCRBYFLOAT f 0.1
    INCRBYFLOAT f -5
    SET f 5.0e3
    INCRBYFLOAT f 2.0e2
    SET f 0
    INCRBYFLOAT f 0.00000000000000001
    INCRBYFLOAT f 1e-18
    SET f 3.123456789012345678
    INCRBYFLOAT f 0
    SET f 1e300
    INCRBYFLOAT f 1
    SET f 17179869184
    INCRBYFLOAT f 1.5
    INCRBYFLOAT f inf
    INCRBYFLOAT f -inf
    INCRBYFLOAT f nan
    INCRBYFLOAT f abc
    INCRBYFLOAT f ""
    INCRBYFLOAT f " 1"
    INCRBYFLOAT f 0x10
    SET f abc
    INCRBYFLOAT f 1
    SET f " 1"
    INCRBYFLOAT f 1
    RPUSH l 1
    INCRBYFLOAT l 1
    SET t 1 EX 100
    INCRBYFLOAT t 1
    TTL t
    INCRBYFLOAT f
  `
  ),
  scenario(
    'APPEND GETRANGE SETRANGE',
    String.raw`
    APPEND k foo
    APPEND k bar
    APPEND k ""
    GETRANGE k 0 -1
    GETRANGE k 0 0
    GETRANGE k -3 -1
    GETRANGE k 4 100
    GETRANGE k 5 3
    GETRANGE k -1 -5
    GETRANGE k -100 2
    GETRANGE k -100 -100
    GETRANGE k 100 200
    GETRANGE missing 0 -1
    SUBSTR k 1 3
    SETRANGE k 3 BAZ
    GET k
    SETRANGE k 10 x
    GET k
    SETRANGE k 0 ""
    SETRANGE none 0 ""
    EXISTS none
    SETRANGE none 3 a
    GET none
    SETRANGE k -1 x
    SETRANGE k 536870912 x
    SETRANGE k abc x
    SETRANGE k 9223372036854775807 x
    GETRANGE k a b
    GETRANGE k 0
    SET n 12345
    GETRANGE n 1 2
    APPEND n 6
    INCR n
    STRLEN n
    RPUSH l a
    APPEND l x
    SETRANGE l 0 x
    GETRANGE l 0 1
    STRLEN l
    STRLEN missing
    SET t v EX 100
    APPEND t w
    TTL t
  `
  ),
  scenario(
    'LCS',
    `
    MSET a ohmytext b mynewtext
    LCS a b
    LCS a b LEN
    LCS a b IDX
    LCS a b IDX WITHMATCHLEN
    LCS a b IDX MINMATCHLEN 4
    LCS a b IDX MINMATCHLEN 4 WITHMATCHLEN
    LCS a b IDX MINMATCHLEN -1
    LCS a b LEN IDX
    LCS a missing
    LCS a missing IDX
    LCS a b BOGUS
    LCS a b MINMATCHLEN
    LCS a
    RPUSH l x
    LCS a l
  `
  )
]);
