import { family, scenario } from '../lib/scenario.js';

export default family('pubsub', [
  scenario(
    'channels',
    `
    PUBLISH c nobody
    s> SUBSCRIBE c d
    s> <
    PUBLISH c hello
    s> <
    PUBLISH d "\\x00\\xff"
    s> <
    PUBLISH e nobody
    s> <!
    s> SUBSCRIBE c
    s> UNSUBSCRIBE c
    PUBLISH c gone
    s> <!
    s> UNSUBSCRIBE nope
    s> UNSUBSCRIBE d
    s> GET works-again
    s> UNSUBSCRIBE
    s> SUBSCRIBE
    PUBLISH c
    PUBLISH
  `
  ),
  scenario(
    'patterns',
    `
    s> PSUBSCRIBE news.* n?ws-[a-c]
    s> <
    # Patterns never overlap here: Redis delivers to a client's matching patterns in hash order.
    PUBLISH news-a second
    s> <
    PUBLISH news.z one
    s> <
    s> SUBSCRIBE news.z
    PUBLISH news.z channel-first
    s> <
    s> <
    s> PUNSUBSCRIBE news.*
    s> PUNSUBSCRIBE nope
    PUBLISH news.z only-channel
    s> <
    s> <!
    s> UNSUBSCRIBE
    s> PUNSUBSCRIBE
    s> PUNSUBSCRIBE
  `
  ),
  scenario(
    'commands allowed while subscribed',
    `
    s> SUBSCRIBE c
    s> GET k
    s> PING
    s> PING payload
    s> MULTI
    s> NOSUCH
    s> RESET
    s> GET k
    PUBLISH c gone
  `
  ),
  scenario(
    'introspection',
    `
    PUBSUB CHANNELS
    s> SUBSCRIBE a b other
    s> <
    s> <
    t> SUBSCRIBE a
    t> PSUBSCRIBE p*
    s> PSUBSCRIBE p* q*
    s> <
    PUBSUB CHANNELS
    PUBSUB CHANNELS ?
    PUBSUB NUMSUB a b nope
    PUBSUB NUMSUB
    PUBSUB NUMPAT
    PUBSUB NUMPAT x
    PUBSUB BOGUS
    PUBSUB
    PUBSUB HELP
  `
  ),
  scenario(
    'publishing from MULTI and scripts',
    `
    s> SUBSCRIBE c
    MULTI
    PUBLISH c one
    PUBLISH c two
    EXEC
    s> <
    s> <
    EVAL "return redis.call('PUBLISH','c','three')" 0
    s> <
  `
  ),
  scenario(
    'sharded channels',
    `
    s> SSUBSCRIBE c
    SPUBLISH c hello
    s> <
    PUBLISH c not-sharded
    s> <!
    PUBSUB SHARDCHANNELS
    PUBSUB SHARDNUMSUB c d
    s> SUNSUBSCRIBE c
    SPUBLISH c gone
  `
  ),
  scenario(
    'keyspace notifications',
    `
    CONFIG SET notify-keyspace-events KEA
    CONFIG GET notify-keyspace-events
    s> PSUBSCRIBE __key*__:*
    SET k v
    s> <
    s> <
    LPUSH l a
    s> <
    s> <
    DEL k
    s> <
    s> <
    GET missing
    s> <!
    CONFIG SET notify-keyspace-events bogus
    CONFIG SET notify-keyspace-events ""
    SET k v
    s> <!
  `
  )
]);
