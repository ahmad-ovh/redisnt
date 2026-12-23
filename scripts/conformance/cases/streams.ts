import { family, scenario } from '../lib/scenario.js';

export default family('streams', [
  scenario(
    'XADD ids',
    `
    XADD x 1-1 f v g w
    XADD x 1-1 f v
    XADD x 0-5 f v
    XADD x 1-* f v
    XADD x 2 f v
    XADD x 2-* f v
    XADD x 1-* f v
    XADD x 0-0 f v
    XADD new 0-0 f v
    EXISTS new
    XADD new 0-* f v
    XADD x * f v
    XADD x abc f v
    XADD x 5-abc f v
    XADD x 99999999999999999999 f v
    XADD y 18446744073709551615-18446744073709551615 f v
    XADD y * f v
    XADD y 18446744073709551615-* f v
    XADD x 5-5 f
    XADD x 5-5
    XADD x
    XADD none NOMKSTREAM * f v
    EXISTS none
    XADD dup 1-1 f 1 f 2
    XRANGE dup - +
    XLEN x
    XLEN missing
    SET s v
    XADD s 1-1 f v
    XLEN s
  `
  ),
  scenario(
    'trimming',
    `
    @150 XADD x {i}-1 f {i}
    XTRIM x MAXLEN 140
    XLEN x
    XTRIM x MAXLEN ~ 20
    XLEN x
    XTRIM x MAXLEN = 20
    XTRIM x MINID 140
    XRANGE x - + COUNT 2
    XTRIM x MINID ~ 145-0
    XLEN x
    XTRIM x MAXLEN ~ 0 LIMIT 5
    XTRIM x MAXLEN 5 LIMIT 5
    XTRIM x MAXLEN -1
    XTRIM x MAXLEN abc
    XTRIM x MINID abc
    XTRIM x MAXLEN 1 MINID 1
    XTRIM x BOGUS 1
    XTRIM x
    XTRIM missing MAXLEN 1
    XADD x MAXLEN 2 200-1 f v
    XRANGE x - +
    XADD x MINID 201 202-1 f v
    XRANGE x - +
    XADD x MAXLEN 0 203-1 f v
    XLEN x
    EXISTS x
    XADD x MAXLEN 2 MAXLEN 3 204-1 f v
    XADD x MAXLEN ~ 5 LIMIT 2 205-1 f v
  `
  ),
  scenario(
    'XRANGE XREVRANGE XDEL XSETID',
    `
    @6 XADD x {i}-1 f {i}
    XADD x 5-2 f last
    XRANGE x - +
    XRANGE x 2 3
    XRANGE x 5 5
    XRANGE x (1-1 (4-1
    XRANGE x 3 1
    XRANGE x - + COUNT 2
    XRANGE x - + COUNT 0
    XRANGE x - + COUNT -1
    XRANGE x - + COUNT abc
    XRANGE x (- +
    XRANGE x (18446744073709551615-18446744073709551615 +
    XRANGE x abc +
    XRANGE x -
    XRANGE missing - +
    XREVRANGE x + -
    XREVRANGE x + - COUNT 2
    XREVRANGE x 3 1
    XREVRANGE x 1 3
    XDEL x 1-1 1-1 99-1
    XDEL missing 1-1
    XDEL x abc
    XDEL x
    XLEN x
    XDEL x 5-2
    XADD x 5-2 f v
    XSETID x 10-0
    XADD x 9-0 f v
    XSETID x 1-0
    XSETID x 20-0 ENTRIESADDED 100 MAXDELETEDID 5-2
    XSETID x 20-0 ENTRIESADDED 1
    XSETID x 20-0 ENTRIESADDED -1 MAXDELETEDID 1-1
    XSETID x 20-0 ENTRIESADDED 100 MAXDELETEDID 30-0
    XSETID missing 1-1
    XINFO STREAM x
    SET s v
    XRANGE s - +
    XDEL s 1-1
  `
  ),
  scenario(
    'XREAD',
    `
    XADD a 1-1 f 1
    XADD a 2-1 f 2
    XADD b 1-1 g 1
    XREAD STREAMS a 0
    XREAD COUNT 1 STREAMS a b 0 0
    XREAD STREAMS a b 2-1 0
    XREAD STREAMS a 2-1
    XREAD STREAMS a $
    XREAD STREAMS missing 0
    XREAD COUNT 0 STREAMS a 0
    XREAD COUNT -1 STREAMS a 0
    XREAD COUNT abc STREAMS a 0
    XREAD BLOCK 10 STREAMS a $
    XREAD BLOCK -1 STREAMS a $
    XREAD BLOCK abc STREAMS a $
    XREAD STREAMS a b 0
    XREAD STREAMS a
    XREAD STREAMS a >
    XREAD STREAMS a abc
    XREAD a 0
    XREAD NOACK STREAMS a 0
    XREAD GROUP g c STREAMS a >
    SET s v
    XREAD STREAMS s 0
  `
  ),
  scenario(
    'consumer group life cycle',
    `
    XGROUP CREATE x g 0
    XGROUP CREATE x g 0 MKSTREAM
    XGROUP CREATE x g 0
    XLEN x
    @5 XADD x {i}-1 f {i}
    XREADGROUP GROUP g alice COUNT 2 STREAMS x >
    XREADGROUP GROUP g bob COUNT 1 STREAMS x >
    XREADGROUP GROUP g alice STREAMS x 0
    XREADGROUP GROUP g alice STREAMS x 1-1
    XREADGROUP GROUP g bob NOACK STREAMS x >
    XREADGROUP GROUP g bob STREAMS x >
    XPENDING x g
    XPENDING x g - + 10
    XPENDING x g - + 10 alice
    XPENDING x g (1-1 + 10
    XPENDING x g IDLE 100000 - + 10
    XPENDING x g - + 0
    XPENDING x g - + -1
    XPENDING x g -
    XPENDING x g - + 10 nobody
    XACK x g 1-1 1-1 99-1
    XACK x nogroup 1-1
    XACK missing g 1-1
    XACK x g abc
    XACK x g
    XINFO GROUPS x
    XINFO CONSUMERS x g
    XDEL x 2-1
    XREADGROUP GROUP g alice STREAMS x 0
    XREADGROUP GROUP g bob STREAMS x 0
    XGROUP CREATECONSUMER x g carol
    XGROUP CREATECONSUMER x g carol
    XGROUP CREATECONSUMER x nogroup carol
    XGROUP DELCONSUMER x g bob
    XGROUP DELCONSUMER x g nobody
    XGROUP DELCONSUMER x nogroup bob
    XPENDING x g
    XGROUP SETID x g 0
    XREADGROUP GROUP g carol COUNT 1 STREAMS x >
    XGROUP SETID x nogroup 0
    XGROUP SETID x g abc
    XGROUP SETID x g $ ENTRIESREAD 3
    XINFO GROUPS x
    XGROUP DESTROY x g
    XGROUP DESTROY x g
    XGROUP DESTROY missing g
    XPENDING x g
    XREADGROUP GROUP g a STREAMS x >
    XREADGROUP GROUP g a STREAMS missing >
    XREADGROUP GROUP g a STREAMS x
    XREADGROUP GROUP g STREAMS x >
    XREADGROUP STREAMS x >
    XGROUP CREATE x g2 abc
    XGROUP CREATE x g2 $ ENTRIESREAD -5
    XGROUP CREATE x g2 0 ENTRIESREAD 2
    XINFO GROUPS x
    XREADGROUP GROUP g2 a STREAMS x $
    XGROUP CREATE x
    XGROUP BOGUS x
    XGROUP
    XGROUP HELP
    SET s v
    XGROUP CREATE s g 0
    XGROUP CREATE s g 0 MKSTREAM
    XREADGROUP GROUP g a STREAMS s >
  `
  ),
  scenario(
    'XCLAIM and XAUTOCLAIM',
    `
    @6 XADD x {i}-1 f {i}
    XADD x 6-1 f 6
    XGROUP CREATE x g 0
    XREADGROUP GROUP g alice STREAMS x >
    XCLAIM x g bob 0 1-1 2-1
    XCLAIM x g bob 1000000 3-1
    XCLAIM x g bob 0 3-1 JUSTID
    XCLAIM x g bob 0 3-1 RETRYCOUNT 7
    XCLAIM x g bob 0 99-1
    XCLAIM x g bob 0 99-1 FORCE
    XCLAIM x g carol 0 1-1 IDLE 50000 JUSTID
    XCLAIM x g carol 0 1-1 LASTID 50-0
    XPENDING x g - + 20
    XCLAIM x nogroup bob 0 1-1
    XCLAIM missing g bob 0 1-1
    XCLAIM x g bob abc 1-1
    XCLAIM x g bob 0 abc
    XCLAIM x g bob 0 1-1 BOGUS
    XCLAIM x g bob 0 1-1 RETRYCOUNT -1
    XCLAIM x g bob 0
    XDEL x 4-1
    XCLAIM x g bob 0 4-1
    XAUTOCLAIM x g dave 0 0 COUNT 2
    XAUTOCLAIM x g dave 0 3-1 COUNT 1 JUSTID
    XAUTOCLAIM x g dave 0 (3-1
    XDEL x 5-1
    XAUTOCLAIM x g dave 0 -
    XAUTOCLAIM x g dave 99999999 0
    XAUTOCLAIM x g dave 0 0 COUNT 0
    XAUTOCLAIM x g dave 0 0 COUNT abc
    XAUTOCLAIM x g dave 0 0 BOGUS
    XAUTOCLAIM x g dave abc 0
    XAUTOCLAIM x g dave 0 abc
    XAUTOCLAIM x nogroup dave 0 0
    XAUTOCLAIM x g dave 0
    XPENDING x g
    XINFO CONSUMERS x g
  `
  ),
  scenario(
    'XINFO',
    `
    XINFO STREAM missing
    XADD x 1-1 f v
    XADD x 2-1 f v
    XINFO STREAM x
    XGROUP CREATE x g 0
    XREADGROUP GROUP g alice COUNT 1 STREAMS x >
    XINFO STREAM x FULL
    XINFO STREAM x FULL COUNT 1
    XINFO STREAM x FULL COUNT abc
    XINFO STREAM x BOGUS
    XINFO GROUPS missing
    XINFO CONSUMERS x nogroup
    XINFO CONSUMERS missing g
    XINFO CONSUMERS x
    XINFO BOGUS x
    XINFO
    XDEL x 1-1 2-1
    XINFO STREAM x
    SET s v
    XINFO STREAM s
    XINFO HELP
  `
  ),
  scenario(
    'nodes decide what ~ trims',
    `
    @250 XADD x {i}-1 f {i}
    XDEL x 40-1 41-1
    XTRIM x MAXLEN ~ 120
    XINFO STREAM x
    XADD x MAXLEN ~ 10 300-1 f v
    XLEN x
    @120 XADD big {i}-1 field{i} "0123456789012345678901234567890123456789012345678901234567890123456789" n {i}
    XTRIM big MAXLEN ~ 50
    XLEN big
    XTRIM big MINID ~ 80 LIMIT 30
    XTRIM big MINID 90
    XINFO STREAM big
    XADD s 5-18446744073709551615 f v
    XADD s 5-* f v
  `
  ),
  scenario(
    'blocked readers',
    `
    XADD x 5-1 f v
    b> XREAD BLOCK 0 STREAMS x $ &
    XGROUP CREATE x g $
    b> <!
    SET x v
    DEL x
    XADD x 6-1 f v
    b> <
    XGROUP CREATE x g $
    b> XREADGROUP GROUP g c BLOCK 0 STREAMS x > &
    XGROUP DESTROY x g
    b> <
    XGROUP CREATE x g $
    b> XREADGROUP GROUP g c BLOCK 0 STREAMS x > &
    DEL x
    b> <
    XGROUP CREATE y g $ MKSTREAM
    b> HELLO 3
    b> XREADGROUP GROUP g c BLOCK 0 STREAMS y > &
    XADD y 1-1 f v
    b> <
    b> XREAD STREAMS y 0
  `
  )
]);
