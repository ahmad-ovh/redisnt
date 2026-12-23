import { family, scenario } from '../lib/scenario.js';

export default family('sets', [
  scenario(
    'membership',
    String.raw`
    SADD s a b c a
    SADD s a
    SADD s "" "\x00"
    SCARD s
    SMEMBERS s
    SISMEMBER s a
    SISMEMBER s z
    SISMEMBER missing a
    SMISMEMBER s a z ""
    SMISMEMBER missing a b
    SREM s a z ""
    SREM missing a
    SREM s b c "\x00"
    EXISTS s
    SMEMBERS missing
    SCARD missing
    SADD n 1 2 03 -1 9223372036854775807 9223372036854775808
    SMEMBERS n
    SISMEMBER n 3
    SADD s
    SADD
    SREM s
    SCARD
    SMISMEMBER s
    SISMEMBER s
    SET str v
    SADD str a
    SREM str a
    SCARD str
    SMEMBERS str
    SISMEMBER str a
    SMISMEMBER str a
  `
  ),
  scenario(
    'SMOVE',
    `
    SADD a x y
    SADD b y
    SMOVE a b x
    SMOVE a b y
    EXISTS a
    SMEMBERS b
    SMOVE a b x
    SMOVE b b x
    SMOVE b b nope
    SMOVE b c x
    SET s v
    SMOVE b s y
    SMOVE s b y
    SMOVE missing s y
    SMOVE a b
  `
  ),
  scenario(
    'SPOP and SRANDMEMBER',
    `
    SPOP missing
    SPOP missing 3
    SRANDMEMBER missing
    SRANDMEMBER missing 3
    SADD s a
    SRANDMEMBER s ~exact
    SRANDMEMBER s -3 ~exact
    SPOP s ~exact
    EXISTS s
    SADD s a b c d
    SRANDMEMBER s 2
    SRANDMEMBER s 10 ~unordered
    SRANDMEMBER s -10
    SRANDMEMBER s 0
    SPOP s 0
    SPOP s 2
    SCARD s
    SPOP s 10
    EXISTS s
    SPOP s -1
    SPOP s abc
    SPOP s 1 2
    SRANDMEMBER s abc
    SRANDMEMBER s 1 2
    SRANDMEMBER s -9223372036854775808
    SET str v
    SPOP str
    SPOP str 0
    SRANDMEMBER str
  `
  ),
  scenario(
    'set algebra',
    `
    SADD a 1 2 3 4
    SADD b 3 4 5
    SADD c 4 x
    SINTER a b
    SINTER a b c
    SINTER a missing
    SUNION a b c
    SUNION missing
    SDIFF a b
    SDIFF a b c
    SDIFF missing a
    SDIFF a a
    SINTERSTORE d a b
    SMEMBERS d
    SUNIONSTORE d a b c
    SCARD d
    SDIFFSTORE d a b
    SMEMBERS d
    SINTERSTORE d a missing
    EXISTS d
    SET str v
    SUNIONSTORE str a b
    TYPE str
    SET str v
    SINTER a str
    SINTER missing str
    SUNION a str
    SDIFF a str
    SDIFF missing str
    SINTERSTORE d a str
    SINTERCARD 2 a b
    SINTERCARD 2 a b LIMIT 1
    SINTERCARD 2 a b LIMIT 0
    SINTERCARD 2 a b LIMIT -1
    SINTERCARD 2 a b LIMIT abc
    SINTERCARD 1 a b
    SINTERCARD 3 a b
    SINTERCARD 0 a
    SINTERCARD -1 a
    SINTERCARD abc a
    SINTERCARD 1 missing
    SINTERCARD 2 a str
    SINTERCARD 1 a BOGUS 1
    SINTER
    SUNIONSTORE d
    SINTERCARD 1
    SINTERCARD
  `
  )
]);
