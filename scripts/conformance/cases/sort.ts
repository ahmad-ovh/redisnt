import { family, scenario } from '../lib/scenario.js';

export default family('sort', [
  scenario(
    'numeric and alphabetic',
    `
    RPUSH l 3 1 2 10 -5 1.5
    SORT l
    SORT l DESC
    SORT l ALPHA
    SORT l LIMIT 1 2
    SORT l LIMIT -5 2
    SORT l LIMIT 0 -1
    SORT l LIMIT 100 5
    SORT l LIMIT 0 0
    SORT l LIMIT a b
    SORT l LIMIT 1
    SORT l BOGUS
    SORT missing
    SORT_RO l DESC
    SORT_RO l STORE d
    RPUSH w b a C "" A
    SORT w
    SORT w ALPHA
    SORT w ALPHA DESC
    SADD s 3 1 2
    SORT s
    ZADD z 1 30 2 20 3 10
    SORT z
    SORT z BY nosort
    SORT z BY nosort DESC
    SORT z BY nosort LIMIT 1 1
    SORT s BY nosort ~unordered
    SORT l BY nosort
    SET str v
    SORT str
    HSET h f v
    SORT h
    SORT
  `
  ),
  scenario(
    'BY GET and STORE',
    `
    RPUSH ids 1 2 3 4
    MSET w_1 30 w_2 10 w_3 20
    MSET name_1 one name_2 two
    HSET h_1 f 5 name x
    HSET h_2 f 1 name y
    HSET h_3 f 9
    SORT ids BY w_*
    SORT ids BY w_* DESC
    SORT ids BY h_*->f
    SORT ids BY w_* GET name_*
    SORT ids GET # GET name_* GET h_*->name
    SORT ids GET constant
    SORT ids GET h_*->
    SORT ids BY name_* ALPHA GET #
    SORT ids BY name_*
    SORT ids BY w_* STORE d
    LRANGE d 0 -1
    TYPE d
    SORT ids GET name_* STORE d
    LRANGE d 0 -1
    SORT missing STORE d
    EXISTS d
    SET str v
    SORT ids STORE str
    TYPE str
    SORT ids BY
    SORT ids GET
    SORT ids STORE
  `
  )
]);
