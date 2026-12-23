import { family, scenario } from '../lib/scenario.js';

export default family('sorted-sets', [
  scenario(
    'ZADD options',
    `
    ZADD z 1 a 2 b
    ZADD z 3 a 4 c
    ZADD z CH 5 a 4 c 6 d
    ZADD z NX 100 a 7 e
    ZADD z XX 8 a 9 nope
    ZADD z XX CH 9 a
    ZADD z GT 1 a
    ZADD z GT CH 20 a
    ZADD z LT CH 2 a
    ZADD z LT 50 a
    ZADD z GT 5 fresh
    ZADD z INCR 1.5 a
    ZADD z NX INCR 1 a
    ZADD z XX INCR 1 nope
    ZADD z GT INCR -1 a
    ZADD z INCR 1 a 2 b
    ZADD z NX XX 1 a
    ZADD z NX GT 1 a
    ZADD z GT LT 1 a
    ZADD z 1
    ZADD z 1 a 2
    ZADD z abc a
    ZADD z nan a
    ZADD z 1 ok abc bad
    ZSCORE z ok
    ZADD z NX
    ZADD z inf i -inf j +inf k
    ZADD z INCR -inf i
    ZRANGE z 0 -1 WITHSCORES
    ZADD xx XX 1 a
    EXISTS xx
    SET s v
    ZADD s 1 a
    ZADD s abc a
  `
  ),
  scenario(
    'score formatting',
    `
    ZADD z 1.0 a 0.1 b 3.14159265358979 c 1e10 d 1e21 e 1e-7 f -0 g 100000000000000000000 h
    ZRANGE z 0 -1 WITHSCORES
    ZADD z 9007199254740993 i 0.30000000000000004 j 1.7976931348623157e308 k 5e-324 l 123456789.123 m 1e17 n 12345678901234567 o
    ZRANGE z 0 -1 WITHSCORES
    ZINCRBY z 0.1 a
    ZINCRBY z 0.2 b
    ZINCRBY z 1 fresh
    ZINCRBY z inf fresh
    ZINCRBY z -inf fresh
    ZINCRBY z nan fresh
    ZINCRBY z abc fresh
    ZINCRBY z 1
    ZADD z 0x1A hex
    ZSCORE z hex
    ZADD z " 1" space
    ZADD z "" empty
    ZSCORE z g
    ZSCORE z missing
    ZSCORE missing a
    ZMSCORE z a missing b
    ZMSCORE missing a b
    ZMSCORE z
  `
  ),
  scenario(
    'rank and count',
    `
    ZADD z 1 a 1 b 2 c 3 d
    ZRANK z a
    ZRANK z d
    ZREVRANK z a
    ZRANK z missing
    ZRANK missing a
    ZREVRANK missing a
    ZRANK z a WITHSCORE
    ZCARD z
    ZCARD missing
    ZCOUNT z 1 2
    ZCOUNT z (1 2
    ZCOUNT z -inf +inf
    ZCOUNT z (1 (1
    ZCOUNT z 3 1
    ZCOUNT z abc 1
    ZCOUNT z ( 1
    ZCOUNT z nan 1
    ZCOUNT missing 0 1
    ZREM z a missing
    ZREM missing a
    ZREM z b c d
    EXISTS z
    ZREM z
    SET s v
    ZRANK s a
    ZCARD s
    ZCOUNT s 0 1
    ZREM s a
    ZSCORE s a
    ZINCRBY s 1 a
  `
  ),
  scenario(
    'ZRANGE forms',
    `
    ZADD z 1 a 2 b 3 c 4 d 5 e
    ZRANGE z 0 -1
    ZRANGE z 0 -1 REV WITHSCORES
    ZRANGE z -2 100
    ZRANGE z 3 1
    ZRANGE z a b
    ZRANGE z 1 3 BYSCORE
    ZRANGE z (1 +inf BYSCORE LIMIT 1 2 WITHSCORES
    ZRANGE z 3 1 BYSCORE REV
    ZRANGE z 1 3 BYSCORE REV
    ZRANGE z -inf +inf BYSCORE LIMIT 0 -1
    ZRANGE z -inf +inf BYSCORE LIMIT -1 2
    ZRANGE z -inf +inf BYSCORE LIMIT 2 0
    ZRANGE z 0 -1 LIMIT 0 1
    ZRANGE z - + BYLEX WITHSCORES
    ZRANGE z 1 2 BYSCORE BYLEX
    ZRANGE z 0 -1 BOGUS
    ZRANGE z 0
    ZRANGE missing 0 -1
    ZREVRANGE z 0 1 WITHSCORES
    ZREVRANGE z 0 1 REV
    ZRANGEBYSCORE z 2 4 LIMIT 1 1 WITHSCORES
    ZRANGEBYSCORE z (2 (4
    ZRANGEBYSCORE z x y
    ZRANGEBYSCORE z 1 2 LIMIT 1
    ZRANGEBYSCORE z 1 2 LIMIT a b
    ZREVRANGEBYSCORE z 4 2 WITHSCORES
    ZREVRANGEBYSCORE z +inf -inf LIMIT 0 2
    ZRANGESTORE d z 1 3
    ZRANGE d 0 -1 WITHSCORES
    ZRANGESTORE d z 2 3 BYSCORE
    ZRANGESTORE d z 0 -1 WITHSCORES
    ZRANGESTORE d z 10 20
    EXISTS d
    ZRANGESTORE d missing 0 -1
    SET s v
    ZRANGE s 0 -1
    ZRANGESTORE d s 0 -1
    ZRANGESTORE s z 0 -1
    TYPE s
  `
  ),
  scenario(
    'lexicographic ranges',
    `
    ZADD z 0 a 0 b 0 c 0 d 0 aa 0 B
    ZRANGEBYLEX z - +
    ZRANGEBYLEX z [a (c
    ZRANGEBYLEX z (a +
    ZRANGEBYLEX z + -
    ZRANGEBYLEX z - + LIMIT 1 2
    ZRANGEBYLEX z a c
    ZRANGEBYLEX z [a c
    ZREVRANGEBYLEX z + -
    ZREVRANGEBYLEX z [c (a LIMIT 0 1
    ZLEXCOUNT z - +
    ZLEXCOUNT z [a [c
    ZLEXCOUNT z x y
    ZLEXCOUNT missing - +
    ZREMRANGEBYLEX z [a [b
    ZREMRANGEBYLEX z x y
    ZRANGE z 0 -1
    ZRANGE z [a [z BYLEX REV
    ZRANGE z [z [a BYLEX REV
  `
  ),
  scenario(
    'removal by range and pops',
    `
    ZADD z 1 a 2 b 3 c 4 d 5 e 6 f 7 g
    ZREMRANGEBYRANK z 0 1
    ZREMRANGEBYRANK z 100 200
    ZREMRANGEBYRANK z a b
    ZREMRANGEBYSCORE z (3 4
    ZREMRANGEBYSCORE z x y
    ZREMRANGEBYSCORE missing 0 1
    ZRANGE z 0 -1
    ZPOPMIN z
    ZPOPMAX z
    ZPOPMIN z 0
    ZPOPMAX z 10
    EXISTS z
    ZPOPMIN z
    ZPOPMIN z 5
    ZPOPMIN z -1
    ZPOPMIN z abc
    ZPOPMIN z 1 2
    ZADD z 1 a 1 b 2 c
    ZPOPMAX z 2
    ZMPOP 1 z MIN
    ZMPOP 1 z MIN
    ZADD z 1 a 2 b
    ZMPOP 2 missing z MAX COUNT 5
    ZMPOP 1 z UP
    ZMPOP 0 z MIN
    ZMPOP 1 z MIN COUNT 0
    ZMPOP 1 z MIN COUNT 1 COUNT 1
    ZMPOP 5 z MIN
    ZMPOP
    SET s v
    ZPOPMIN s
    ZMPOP 1 s MIN
    ZREMRANGEBYRANK s 0 1
  `
  ),
  scenario(
    'ZUNION ZINTER ZDIFF',
    `
    ZADD a 1 x 2 y 3 z
    ZADD b 10 y 20 z 30 w
    SADD s x y
    ZUNION 2 a b WITHSCORES
    ZUNION 2 a b
    ZUNION 2 a b WEIGHTS 2 0.5 AGGREGATE MAX WITHSCORES
    ZUNION 2 a s WITHSCORES
    ZINTER 2 a b WITHSCORES
    ZINTER 2 a b AGGREGATE MIN WITHSCORES
    ZINTER 3 a b s WITHSCORES
    ZINTER 2 a missing
    ZDIFF 2 a b WITHSCORES
    ZDIFF 1 missing
    ZDIFF 2 a b WEIGHTS 1 1
    ZUNIONSTORE d 2 a b
    ZRANGE d 0 -1 WITHSCORES
    ZINTERSTORE d 2 a b WEIGHTS 1 -1
    ZRANGE d 0 -1 WITHSCORES
    ZDIFFSTORE d 2 a b
    ZDIFFSTORE d 2 a a
    EXISTS d
    ZUNIONSTORE a 2 a b
    ZRANGE a 0 -1 WITHSCORES
    ZINTERCARD 2 a b
    ZINTERCARD 2 a b LIMIT 1
    ZINTERCARD 2 a b LIMIT -1
    ZINTERCARD 0 a
    ZADD i inf x
    ZADD j -inf x
    ZUNION 2 i j WITHSCORES
    ZUNION 1 i WEIGHTS 0 WITHSCORES
    ZUNIONSTORE d 0 a
    ZUNIONSTORE d -1 a
    ZUNIONSTORE d abc a
    ZUNIONSTORE d 3 a b
    ZUNIONSTORE d 2 a b WEIGHTS 1
    ZUNIONSTORE d 2 a b WEIGHTS 1 x
    ZUNIONSTORE d 2 a b AGGREGATE AVG
    ZUNIONSTORE d 2 a b WITHSCORES
    ZUNIONSTORE d 2 a b BOGUS
    ZUNION 0 a
    ZINTER 0 a
    ZUNIONSTORE d 1
    SET str v
    ZUNION 2 a str
    ZINTER 2 missing str
    ZDIFF 2 a str
    ZUNIONSTORE str 1 a
    TYPE str
  `
  ),
  scenario(
    'ZRANDMEMBER',
    `
    ZRANDMEMBER missing
    ZRANDMEMBER missing 2
    ZADD z 1 a
    ZRANDMEMBER z ~exact
    ZRANDMEMBER z -2 WITHSCORES ~exact
    ZADD z 2 b 3 c
    ZRANDMEMBER z 2
    ZRANDMEMBER z 10 WITHSCORES ~pairs
    ZRANDMEMBER z -7
    ZRANDMEMBER z 0
    ZRANDMEMBER z abc
    ZRANDMEMBER z 1 BOGUS
    ZRANDMEMBER z -9223372036854775808
  `
  ),
  scenario(
    'large sorted sets keep order after conversion',
    `
    @300 ZADD z {i} m{i}
    ZRANK z m150
    ZREVRANK z m150
    ZRANGE z 100 105 WITHSCORES
    ZRANGE z (290 +inf BYSCORE
    ZADD z 0.5 m299
    ZRANGE z 0 3 WITHSCORES
    ZREMRANGEBYRANK z 10 -10
    ZRANGE z 0 -1 WITHSCORES
  `
  )
]);
