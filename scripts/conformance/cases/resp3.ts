import { family, scenario } from '../lib/scenario.js';

export default family('resp3', [
  scenario(
    'HELLO',
    `
    HELLO
    HELLO 3
    HELLO
    HELLO 2
    GET missing
    HELLO 4
    HELLO 1
    HELLO abc
    HELLO 3 SETNAME conn
    CLIENT GETNAME
    HELLO 3 SETNAME "with space"
    HELLO 3 AUTH default x
    HELLO 3 AUTH nobody x
    HELLO 3 AUTH default
    HELLO 3 BOGUS
    RESET
    GET missing
  `
  ),
  scenario(
    'scripts choose their own protocol',
    `
    HELLO 3
    ZADD z 1 a 2.5 b
    HSET h f v
    EVAL "return redis.call('ZRANGE', 'z', 0, -1, 'WITHSCORES')" 0
    EVAL "return redis.call('HGETALL', 'h')" 0
    EVAL "return redis.call('ZSCORE', 'z', 'b')" 0
    EVAL "redis.setresp(3) return redis.call('HGETALL', 'h')" 0
    EVAL "redis.setresp(3) return #redis.call('ZRANGE', 'z', 0, -1, 'WITHSCORES')" 0
    ZRANGE z 0 -1 WITHSCORES
  `
  ),
  scenario(
    'shapes of data replies',
    `
    HELLO 3
    GET missing
    MSET a 1 b 2
    MGET a missing b
    LPOP missing
    LPOP missing 2
    HSET h f 1 g 2
    HGETALL h
    HGETALL missing
    HKEYS h
    HRANDFIELD h 10 WITHVALUES ~unordered
    HRANDFIELD missing 2 WITHVALUES
    HSCAN h 0
    SADD s a b
    SMEMBERS s
    SMEMBERS missing
    SINTER s s
    SUNION s missing
    SDIFF s missing
    SPOP missing
    SPOP missing 2
    SRANDMEMBER s 5 ~unordered
    SMISMEMBER s a z
    ZADD z 1 a 2.5 b inf c -inf d
    ZSCORE z a
    ZSCORE z b
    ZSCORE z c
    ZSCORE z missing
    ZMSCORE z a missing d
    ZINCRBY z 1.1 a
    ZADD z INCR 1 a
    ZADD z NX INCR 1 a
    ZRANGE z 0 -1
    ZRANGE z 0 -1 WITHSCORES
    ZRANGEBYSCORE z -inf +inf WITHSCORES
    ZREVRANGE z 0 -1 WITHSCORES
    ZUNION 1 z WITHSCORES
    ZINTER 1 z WITHSCORES
    ZDIFF 1 z WITHSCORES
    ZRANDMEMBER z 10 WITHSCORES ~unordered
    ZSCAN z 0
    ZRANK z missing
    ZPOPMIN z
    ZPOPMIN z 2
    ZPOPMAX missing
    ZMPOP 1 z MAX
    ZMPOP 1 missing MAX
    BZPOPMIN missing 0.05
    LMPOP 1 missing LEFT
    BLPOP missing 0.05
    INCRBYFLOAT f 1.5
    EXISTS a
    TYPE a
    SET a v NX
    SET a v GET
    LCS a b IDX
    GEOADD g 13.361389 38.115556 Palermo
    GEOPOS g Palermo missing
    GEODIST g Palermo Palermo
    GEODIST g Palermo missing
    GEOSEARCH g FROMLONLAT 13 38 BYRADIUS 200 km ASC WITHCOORD WITHDIST WITHHASH
    SORT missing
    GET h
  `
  ),
  scenario(
    'streams',
    `
    HELLO 3
    XADD x 1-1 f v
    XRANGE x - +
    XREAD STREAMS x 0
    XREAD STREAMS x $
    XGROUP CREATE x g 0
    XREADGROUP GROUP g c STREAMS x >
    XPENDING x g
    XPENDING x g - + 10
    XINFO STREAM x
    XINFO STREAM x FULL
    XINFO GROUPS x
    XINFO CONSUMERS x g
    XAUTOCLAIM x g c 0 0
  `
  ),
  scenario(
    'transactions and scripts',
    `
    HELLO 3
    SADD s a
    MULTI
    GET missing
    SMEMBERS s
    EXEC
    WATCH s
    b> SADD s b
    MULTI
    EXEC
    EVAL "return true" 0
    EVAL "return false" 0
    EVAL "return nil" 0
    EVAL "redis.setresp(3) return true" 0
    EVAL "redis.setresp(3) return redis.call('SMEMBERS','s')" 0
    EVAL "redis.setresp(3) return type(redis.call('SMEMBERS','s').set)" 0
    EVAL "return redis.call('SMEMBERS','s')" 0 ~unordered
    EVAL "return {double=3.5}" 0
    EVAL "return {big_number='12345678901234567890'}" 0
    EVAL "return {map={a=1}}" 0
    EVAL "return {set={a=true}}" 0
    EVAL "return {verbatim_string={string='text',format='txt'}}" 0
  `
  ),
  scenario(
    'push messages and normal commands share the connection',
    `
    s> HELLO 3
    s> SUBSCRIBE c
    s> GET missing
    s> PING
    PUBLISH c hello
    s> <
    s> PSUBSCRIBE c*
    PUBLISH c both
    s> <
    s> <
    s> UNSUBSCRIBE c
    s> PUNSUBSCRIBE
    s> UNSUBSCRIBE
  `
  ),
  scenario(
    'client side caching',
    `
    s> HELLO 3
    s> CLIENT TRACKING on
    s> CLIENT TRACKINGINFO
    s> SET k 1
    s> GET k
    SET k 2
    s> <
    SET k 3
    s> <!
    s> CLIENT CACHING yes
    s> CLIENT TRACKING off
    s> CLIENT TRACKING on BCAST PREFIX user:
    SET user:1 x
    s> <
    SET other x
    s> <!
    s> CLIENT TRACKING on OPTIN OPTOUT
    s> CLIENT TRACKING bogus
  `
  ),
  scenario(
    'server replies',
    `
    HELLO 3
    CONFIG GET maxmemory
    PUBSUB NUMSUB c
    COMMAND INFO get
    ACL GETUSER default
    CLIENT TRACKINGINFO
    MEMORY STATS
    INFO server
    FUNCTION LIST
    LATENCY HISTOGRAM nosuch
  `
  )
]);
