import { family, scenario } from '../lib/scenario.js';

export default family('bitops', [
  scenario(
    'SETBIT and GETBIT',
    `
    SETBIT b 7 1
    SETBIT b 7 0
    SETBIT b 100 1
    STRLEN b
    GET b
    GETBIT b 100
    GETBIT b 101
    GETBIT b 100000
    GETBIT missing 0
    SETBIT b 7 2
    SETBIT b 7 -1
    SETBIT b -1 1
    SETBIT b 4294967296 1
    SETBIT b abc 1
    GETBIT b -1
    GETBIT b abc
    SET n 1
    GETBIT n 2
    SETBIT n 6 1
    GET n
    RPUSH l a
    SETBIT l 0 1
    GETBIT l 0
    SETBIT b 1
    GETBIT b
  `
  ),
  scenario(
    'BITCOUNT ranges',
    `
    SET k foobar
    BITCOUNT k
    BITCOUNT k 0 0
    BITCOUNT k 1 1
    BITCOUNT k -2 -1
    BITCOUNT k 3 1
    BITCOUNT k -100 -200
    BITCOUNT k 5 30 BIT
    BITCOUNT k 5 30 bit
    BITCOUNT k -9 -3 BIT
    BITCOUNT k 1 1 BYTE
    BITCOUNT k 0
    BITCOUNT k 0 -1 BOGUS
    BITCOUNT k a b
    BITCOUNT k 0 -1 BIT x
    BITCOUNT missing
    BITCOUNT missing 0 5
    BITCOUNT missing a b
    BITCOUNT
    RPUSH l a
    BITCOUNT l
  `
  ),
  scenario(
    'BITPOS ranges',
    String.raw`
    SET k "\xff\xf0\x00"
    BITPOS k 0
    BITPOS k 1
    BITPOS k 1 2
    BITPOS k 0 0 0
    BITPOS k 0 0 1
    BITPOS k 1 2 2
    BITPOS k 0 5 9 BIT
    BITPOS k 0 7 15 BIT
    BITPOS k 1 -8 -1 BIT
    BITPOS k 1 -1
    BITPOS k 0 -100 -1
    BITPOS k 1 5 1
    SET ones "\xff\xff"
    BITPOS ones 0
    BITPOS ones 0 0
    BITPOS ones 0 0 -1
    SET zeros "\x00\x00"
    BITPOS zeros 1
    BITPOS missing 0
    BITPOS missing 1
    BITPOS missing 0 0 -1
    BITPOS k 2
    BITPOS k a
    BITPOS k 0 a
    BITPOS k 0 0 1 BOGUS
    BITPOS k
    RPUSH l a
    BITPOS l 0
  `
  ),
  scenario(
    'BITOP',
    String.raw`
    MSET a "\xff\x0f" b "\x0f" c "abc"
    BITOP AND d a b
    GET d
    BITOP OR d a b c
    GET d
    BITOP XOR d a c
    GET d
    BITOP NOT d a
    GET d
    BITOP NOT d a b
    BITOP not d c
    GET d
    BITOP AND d a missing
    GET d
    BITOP AND d missing missing2
    EXISTS d
    BITOP BOGUS d a
    BITOP AND d
    BITOP AND
    RPUSH l x
    BITOP AND d a l
    BITOP OR l a b
    TYPE l
  `
  ),
  scenario(
    'BITFIELD reads writes and overflow',
    `
    BITFIELD b SET u8 0 255 GET u8 0 GET i8 0 GET u4 4
    BITFIELD b INCRBY u8 0 1
    BITFIELD b SET u8 #1 200 GET u8 8
    BITFIELD b OVERFLOW SAT INCRBY u8 #1 100 OVERFLOW FAIL INCRBY u8 #1 1 GET u8 #1
    BITFIELD b OVERFLOW WRAP INCRBY i8 100 127 INCRBY i8 100 1
    BITFIELD b OVERFLOW SAT INCRBY i8 100 -500
    BITFIELD b OVERFLOW FAIL SET u8 0 256 SET i8 0 -129
    BITFIELD b SET i64 0 -9223372036854775808 INCRBY i64 0 -1
    BITFIELD b OVERFLOW SAT INCRBY i64 0 9223372036854775807 INCRBY i64 0 9223372036854775807
    BITFIELD b SET u63 0 9223372036854775807 INCRBY u63 0 1
    BITFIELD b OVERFLOW SAT SET u8 0 -1
    BITFIELD b SET u8 0 -1
    GET b
    BITFIELD b GET u64 0
    BITFIELD b GET i65 0
    BITFIELD b GET u0 0
    BITFIELD b GET x8 0
    BITFIELD b GET u8 -1
    BITFIELD b GET u8 #-1
    BITFIELD b GET u8 4294967296
    BITFIELD b GET u8 abc
    BITFIELD b SET u8 0 abc
    BITFIELD b OVERFLOW BOGUS
    BITFIELD b BOGUS u8 0
    BITFIELD b GET u8
    BITFIELD b
    BITFIELD missing GET u8 0
    EXISTS missing
    BITFIELD missing SET u8 0 0
    EXISTS missing
    BITFIELD_RO b GET u8 0 GET i4 2
    BITFIELD_RO b SET u8 0 1
    BITFIELD_RO b INCRBY u8 0 1
    BITFIELD_RO b
    RPUSH l a
    BITFIELD l GET u8 0
    BITFIELD l SET u8 0 1
  `
  )
]);
