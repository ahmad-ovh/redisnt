import { family, scenario } from '../lib/scenario.js';

export default family('transactions', [
  scenario(
    'MULTI EXEC DISCARD',
    `
    MULTI
    SET a 1
    INCR a
    GET a
    EXEC
    MULTI
    EXEC
    MULTI
    SET a 100
    DISCARD
    GET a
    EXEC
    DISCARD
    MULTI
    MULTI
    EXEC
    MULTI
    WATCH a
    EXEC
    MULTI x
    EXEC
    MULTI
    EXEC x
    EXEC
    UNWATCH
  `
  ),
  scenario(
    'errors while queueing abort the transaction',
    `
    SET a 1
    MULTI
    SET a 2
    NOSUCHCOMMAND x
    EXEC
    GET a
    MULTI
    GET
    SET a 3
    EXEC
    GET a
    MULTI
    NOSUCHCOMMAND
    DISCARD
    GET a
  `
  ),
  scenario(
    'errors while executing do not',
    `
    SET s v
    MULTI
    LPUSH s x
    SET b 1
    INCR s
    SET s w EX abc
    INCR b
    EXEC
    MGET s b
  `
  ),
  scenario(
    'WATCH detects other clients',
    `
    SET k 1
    WATCH k
    b> SET k 2
    MULTI
    SET k 3
    EXEC
    GET k
    WATCH k
    MULTI
    SET k 3
    EXEC
    WATCH k
    SET k 4
    MULTI
    EXEC
    WATCH k
    b> SET k 5
    UNWATCH
    MULTI
    GET k
    EXEC
    WATCH k
    b> SET k 6
    MULTI
    DISCARD
    MULTI
    GET k
    EXEC
    WATCH k other
    b> SET unrelated 1
    MULTI
    GET k
    EXEC
    WATCH
  `
  ),
  scenario(
    'what counts as touching a watched key',
    `
    WATCH created
    b> SET created 1
    MULTI
    PING
    EXEC
    WATCH created
    b> DEL created
    MULTI
    PING
    EXEC
    WATCH missing
    b> DEL missing
    MULTI
    PING
    EXEC
    SET k v
    WATCH k
    b> SET k v
    MULTI
    PING
    EXEC
    WATCH k
    b> GET k
    MULTI
    PING
    EXEC
    WATCH k
    b> EXPIRE k 1000
    MULTI
    PING
    EXEC
    SADD s a
    WATCH s
    b> SADD s a
    MULTI
    PING
    EXEC
    WATCH s
    b> FLUSHALL
    MULTI
    PING
    EXEC
    WATCH s
    b> FLUSHALL
    MULTI
    PING
    EXEC
  `
  ),
  scenario(
    'a watched key that expires',
    `
    SET k v PX 60
    WATCH k
    sleep 150
    MULTI
    PING
    EXEC
  `
  ),
  scenario(
    'blocking commands do not block inside MULTI',
    `
    MULTI
    BLPOP q 0
    BRPOPLPUSH q r 0
    BLMOVE q r LEFT LEFT 0
    BZPOPMIN z 0
    XREAD BLOCK 0 STREAMS s $
    EXEC
    MULTI
    SUBSCRIBE c
    DISCARD
  `
  ),
  scenario(
    'unordered replies inside EXEC',
    `
    SADD s a b c x y z
    HSET h a 1 b 2 c 3
    MULTI
    SMEMBERS s
    HGETALL h
    SCARD s
    EXPIRE s 100
    TTL s
    EXEC
  `
  )
]);
