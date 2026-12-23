import { family, scenario } from '../lib/scenario.js';

export default family('blocking', [
  scenario(
    'which key serves a client that waits for several',
    `
    b> BLPOP k1 k2 0 &
    MULTI
    RPUSH k2 second
    RPUSH k1 first
    EXEC
    b> <
    DEL k1 k2
    b> BLPOP k1 k2 0 &
    SET k1 text
    RPUSH k2 x
    b> <
    b> BLMOVE k2 k1 LEFT LEFT 0 &
    RPUSH k2 y
    b> <
    LRANGE k2 0 -1
    BLPOP k9 -0.0001 0.01
    MULTI
    BLPOP k9 0
    BLMOVE k9 k8 LEFT LEFT 0
    BLMPOP 0 1 k9 LEFT
    EXEC
  `
  ),
  scenario(
    'BLPOP and BRPOP',
    `
    RPUSH q a b
    BLPOP q 0
    BRPOP missing q 0
    BLPOP q 0.05
    BLPOP q -1
    BLPOP q abc
    BLPOP q 1e400
    BLPOP q
    BLPOP
    b> BLPOP q 0 &
    RPUSH q x y
    b> <
    LRANGE q 0 -1
    DEL q
    b> BRPOP q1 q2 5 &
    LPUSH q2 z
    b> <
    EXISTS q2
    SET s v
    BLPOP s 1
    BLPOP missing s 1
  `
  ),
  scenario(
    'waiting clients are served in order',
    `
    b> BLPOP q 0 &
    c> BLPOP q 0 &
    d> BLPOP q 0 &
    RPUSH q 1
    b> <
    c> <!
    RPUSH q 2 3 4
    c> <
    d> <
    LRANGE q 0 -1
  `
  ),
  scenario(
    'a blocked client only wakes for its type',
    `
    b> BLPOP k 0 &
    SET k v
    b> <!
    DEL k
    ZADD k 1 a
    b> <!
    DEL k
    RPUSH k done
    b> <
  `
  ),
  scenario(
    'BLMOVE BRPOPLPUSH BLMPOP',
    `
    b> BLMOVE src dst LEFT RIGHT 0 &
    RPUSH src a
    b> <
    LRANGE dst 0 -1
    b> BRPOPLPUSH src dst 0 &
    RPUSH src b
    b> <
    LRANGE dst 0 -1
    BLMOVE src dst LEFT RIGHT 0.05
    BRPOPLPUSH src dst 0.05
    BLMOVE src dst UP RIGHT 1
    BLMOVE src dst LEFT RIGHT -1
    SET s v
    b> BRPOPLPUSH src s 0 &
    RPUSH src c
    b> <
    LRANGE src 0 -1
    DEL src
    b> BLMPOP 0 2 l1 l2 LEFT COUNT 2 &
    RPUSH l2 x y z
    b> <
    LRANGE l2 0 -1
    BLMPOP 0.05 1 missing LEFT
    BLMPOP 0 0 l2 LEFT
    BLMPOP -1 1 l2 LEFT
    BLMPOP 0 1 l2 UP
  `
  ),
  scenario(
    'chained moves',
    `
    b> BRPOPLPUSH l1 l2 0 &
    c> BRPOPLPUSH l2 l3 0 &
    RPUSH l1 item
    b> <
    c> <
    LRANGE l3 0 -1
    EXISTS l1 l2
  `
  ),
  scenario(
    'BZPOPMIN BZPOPMAX BZMPOP',
    `
    ZADD z 1 a 2 b
    BZPOPMIN z 0
    BZPOPMAX z 0
    BZPOPMIN z 0.05
    b> BZPOPMIN z y 0 &
    ZADD y 5 m
    b> <
    b> BZPOPMAX z 0 &
    ZADD z 1 a 2 b 3 c
    b> <
    BZMPOP 0 1 z MIN COUNT 5
    b> BZMPOP 0 1 z MAX COUNT 2 &
    ZADD z 1 a 2 b 3 c
    b> <
    BZMPOP 0.05 1 missing MIN
    BZMPOP 0 1 z UP
    BZPOPMIN z abc
    SET s v
    BZPOPMIN s 1
  `
  ),
  scenario(
    'XREAD BLOCK and XREADGROUP BLOCK',
    `
    b> XREAD BLOCK 0 STREAMS x $ &
    XADD x 1-1 f v
    b> <
    b> XREAD BLOCK 0 STREAMS x 1-1 &
    XADD x 2-1 f v
    b> <
    XREAD BLOCK 30 STREAMS x $
    XGROUP CREATE x g $
    b> XREADGROUP GROUP g alice BLOCK 0 STREAMS x > &
    XADD x 3-1 f v
    b> <
    XREADGROUP GROUP g alice BLOCK 30 STREAMS x >
    b> XREADGROUP GROUP g alice BLOCK 0 STREAMS x > &
    XGROUP DESTROY x g
    b> <
    XGROUP CREATE x g $
    b> XREADGROUP GROUP g alice BLOCK 0 STREAMS x > &
    DEL x
    b> <
  `
  ),
  scenario(
    'writes in MULTI and scripts wake clients once finished',
    `
    b> BLPOP q 0 &
    MULTI
    RPUSH q a
    LPOP q
    EXEC
    b> <!
    MULTI
    RPUSH q a
    RPUSH q b
    EXEC
    b> <
    LRANGE q 0 -1
    DEL q
    b> BLPOP q 0 &
    EVAL "redis.call('RPUSH','q','x') redis.call('RPUSH','q','y') return 1" 0
    b> <
    b> LPOP q
    b> BLPOP q 0 &
    RPUSH tmp r
    RENAME tmp q
    b> <
  `
  ),
  scenario(
    'CLIENT UNBLOCK',
    `
    CLIENT UNBLOCK 999999
    CLIENT UNBLOCK abc
    CLIENT UNBLOCK 999999 BOGUS
  `
  ),
  scenario(
    'WAIT returns immediately without replicas',
    `
    WAIT 0 10
    WAIT abc 10
    WAIT 0 -1
  `
  )
]);
