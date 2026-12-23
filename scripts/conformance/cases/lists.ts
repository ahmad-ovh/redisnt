import { family, scenario } from '../lib/scenario.js';

export default family('lists', [
  scenario(
    'push pop length',
    String.raw`
    LPUSH l a b c
    RPUSH l d e "" "\x00"
    LRANGE l 0 -1
    LLEN l
    LPOP l
    RPOP l
    LPOP l 0
    LPOP l 2
    RPOP l 100
    EXISTS l
    LPOP l
    LPOP l 5
    LPOP l 0
    RPOP l 0
    LPOP l -1
    LPOP l abc
    LPOP l 1 2
    LPUSHX l a
    RPUSHX l a
    EXISTS l
    RPUSH l a
    LPUSHX l x y
    RPUSHX l z
    LRANGE l 0 -1
    LPUSH l
    LPUSH
    LLEN
    LLEN missing
    LPOP
    SET s v
    LPUSH s a
    RPUSHX s a
    LPOP s
    LPOP s 0
    LLEN s
    LRANGE s 0 -1
  `
  ),
  scenario(
    'LRANGE LINDEX LSET LTRIM indexes',
    `
    RPUSH l a b c d e
    LRANGE l 1 3
    LRANGE l -2 -1
    LRANGE l -100 100
    LRANGE l 3 1
    LRANGE l 5 10
    LRANGE l a b
    LRANGE l 0 9223372036854775808
    LRANGE l 0
    LRANGE missing 0 -1
    LINDEX l 0
    LINDEX l -1
    LINDEX l 5
    LINDEX l -6
    LINDEX l abc
    LINDEX missing 0
    LSET l 0 A
    LSET l -1 E
    LSET l 5 x
    LSET l -6 x
    LSET l abc x
    LSET missing 0 x
    LRANGE l 0 -1
    LTRIM l 1 -2
    LRANGE l 0 -1
    LTRIM l -100 1
    LRANGE l 0 -1
    LTRIM l 5 10
    EXISTS l
    LTRIM missing 0 1
    LTRIM l a b
    SET s v
    LINDEX s 0
    LSET s 0 a
    LTRIM s 0 1
  `
  ),
  scenario(
    'LINSERT LREM',
    `
    RPUSH l a b a c a
    LINSERT l BEFORE b x
    LINSERT l after b y
    LINSERT l BEFORE nope z
    LINSERT missing BEFORE a z
    LINSERT l MIDDLE a z
    LINSERT l BEFORE a
    LRANGE l 0 -1
    LREM l 1 a
    LRANGE l 0 -1
    LREM l -1 a
    LRANGE l 0 -1
    LREM l 0 a
    LREM l 0 nope
    LREM missing 0 a
    LREM l abc a
    LRANGE l 0 -1
    LREM l 0 x
    LREM l 0 b
    LREM l 0 y
    LREM l 0 c
    EXISTS l
    SET s v
    LINSERT s BEFORE a b
    LREM s 0 a
  `
  ),
  scenario(
    'LPOS',
    `
    RPUSH l a b c 1 2 3 c c
    LPOS l c
    LPOS l c RANK 2
    LPOS l c RANK -1
    LPOS l c RANK -4
    LPOS l c COUNT 2
    LPOS l c COUNT 0
    LPOS l c COUNT 0 RANK -1
    LPOS l c COUNT 0 MAXLEN 3
    LPOS l c COUNT 0 RANK 2 MAXLEN 0
    LPOS l c MAXLEN 1 RANK -1
    LPOS l nope
    LPOS l nope COUNT 1
    LPOS missing a
    LPOS missing a COUNT 1
    LPOS l c RANK 0
    LPOS l c RANK -9223372036854775808
    LPOS l c COUNT -1
    LPOS l c MAXLEN -1
    LPOS l c RANK abc
    LPOS l c BOGUS 1
    LPOS l c RANK
    LPOS l
    SET s v
    LPOS s a
  `
  ),
  scenario(
    'LMOVE RPOPLPUSH LMPOP',
    `
    RPUSH a 1 2 3
    RPOPLPUSH a b
    RPOPLPUSH a a
    LRANGE a 0 -1
    LMOVE a b LEFT RIGHT
    LMOVE a b right left
    LRANGE b 0 -1
    EXISTS a
    LMOVE a b LEFT LEFT
    LMOVE a b UP LEFT
    LMOVE a b LEFT
    LMOVE b b LEFT RIGHT
    LRANGE b 0 -1
    SET s v
    LMOVE b s LEFT LEFT
    LMOVE s b LEFT LEFT
    LMOVE missing s LEFT LEFT
    RPOPLPUSH b s
    LRANGE b 0 -1
    LMPOP 1 b LEFT
    LMPOP 2 missing b RIGHT COUNT 10
    LMPOP 1 missing LEFT
    LMPOP 0 b LEFT
    LMPOP -1 b LEFT
    LMPOP abc b LEFT
    LMPOP 2 b LEFT
    LMPOP 1 b UP
    LMPOP 1 b LEFT COUNT 0
    LMPOP 1 b LEFT COUNT -1
    LMPOP 1 b LEFT COUNT 1 COUNT 1
    LMPOP 1 b LEFT BOGUS 1
    LMPOP 1 s LEFT
    LMPOP 2 missing s LEFT
    LMPOP
  `
  ),
  scenario(
    'long lists cross node boundaries',
    `
    @600 RPUSH l item-with-some-length-{i}
    LLEN l
    LINDEX l 300
    LINDEX l -300
    LRANGE l 250 260
    LSET l 301 changed
    LINSERT l BEFORE changed inserted
    LRANGE l 299 304
    LTRIM l 100 -100
    LLEN l
    LRANGE l 0 2
    LREM l 2 item-with-some-length-150
    LPOS l item-with-some-length-400
    LPOP l 150
    LLEN l
  `
  )
]);
