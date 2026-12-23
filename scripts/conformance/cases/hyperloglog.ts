import { family, scenario } from '../lib/scenario.js';

export default family('hyperloglog', [
  scenario(
    'PFADD and PFCOUNT',
    String.raw`
    PFADD h
    PFADD h
    EXISTS h
    PFCOUNT h
    PFADD h a b c
    PFADD h a b c
    PFCOUNT h
    PFADD h ""
    PFADD h "\x00\xff"
    PFCOUNT h
    PFCOUNT missing
    PFCOUNT h missing
    TYPE h
    STRLEN h
    PFADD
    PFCOUNT
  `
  ),
  scenario(
    'estimates are the same estimates',
    `
    @1500 PFADD h e{i}
    PFCOUNT h
    STRLEN h
    @800 PFADD g x{i} e{i}
    PFCOUNT g
    PFCOUNT h g
    PFMERGE m h g
    PFCOUNT m
    PFMERGE m
    PFCOUNT m
    PFMERGE fresh
    PFCOUNT fresh
    PFMERGE fresh missing h
    PFCOUNT fresh
  `
  ),
  scenario(
    'keys that are not HyperLogLogs',
    `
    SET s notahll
    PFADD s a
    PFCOUNT s
    PFMERGE d s
    PFMERGE s d
    RPUSH l a
    PFADD l a
    PFCOUNT l
    PFCOUNT missing l
    PFMERGE d l
    PFMERGE l d
    SET empty ""
    PFCOUNT empty
    PFMERGE
  `
  )
]);
