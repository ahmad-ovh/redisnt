import { family, scenario } from '../lib/scenario.js';

/** Cursors are opaque, so iterations are compared by everything they return, not page by page. */
export default family('scan', [
  scenario(
    'full iterations',
    `
    @500 SET key:{i} {i}
    RPUSH list a
    HSET hash f v
    *SCAN 0
    *SCAN 0 COUNT 7
    *SCAN 0 MATCH key:1* COUNT 50
    *SCAN 0 TYPE list
    *SCAN 0 TYPE LIST
    *SCAN 0 TYPE nosuchtype
    *SCAN 0 MATCH h* TYPE hash COUNT 1000
    @300 SADD s m{i}
    @300 HSET h f{i} {i}
    @300 ZADD z {i} m{i}
    *SSCAN s 0 COUNT 9
    *SSCAN s 0 MATCH m2?
    *HSCAN h 0 COUNT 9
    *HSCAN h 0 MATCH f1?
    *ZSCAN z 0 COUNT 9
    *ZSCAN z 0 MATCH m1*
  `
  ),
  scenario(
    'small collections come in one page',
    `
    SADD ints 1 2 3
    SADD s a b c
    HSET h a 1 b 2
    ZADD z 1 a 2.5 b
    SSCAN ints 0
    SSCAN ints 0 COUNT 1
    SSCAN s 0 MATCH a
    HSCAN h 0
    HSCAN h 0 MATCH b COUNT 1
    ZSCAN z 0
    ZSCAN z 0 MATCH nope
    SCAN 0 COUNT 100
  `
  ),
  scenario(
    'arguments',
    `
    SCAN 0
    SCAN abc
    SCAN -1
    SCAN 0 COUNT 0
    SCAN 0 COUNT -1
    SCAN 0 COUNT abc
    SCAN 0 COUNT
    SCAN 0 BOGUS 1
    SCAN 0 MATCH
    SCAN
    SSCAN missing 0
    HSCAN missing 0
    ZSCAN missing 0
    SSCAN missing abc
    SSCAN s
    SET str v
    SSCAN str 0
    HSCAN str 0
    ZSCAN str 0
    SADD s a
    SSCAN s 0 TYPE set
    HSCAN s 0
  `
  )
]);
