import { family, scenario } from '../lib/scenario.js';

export default family('hashes', [
  scenario(
    'HSET HGET and friends',
    String.raw`
    HSET h a 1 b 2
    HSET h a 9 c 3
    HGET h a
    HGET h missing
    HGET missing a
    HMSET h d 4 "" empty bin "\x00\xff"
    HGETALL h
    HKEYS h
    HVALS h
    HLEN h
    HGET h ""
    HMGET h a missing bin a
    HMGET missing a b
    HGETALL missing
    HKEYS missing
    HVALS missing
    HLEN missing
    HEXISTS h a
    HEXISTS h zz
    HEXISTS missing a
    HSTRLEN h bin
    HSTRLEN h zz
    HSTRLEN missing a
    HSETNX h a 5
    HSETNX h new 5
    HSETNX fresh f v
    HDEL h a a zz
    HDEL missing a
    HDEL h b c d "" bin new
    EXISTS h
    HSET h a
    HSET h a 1 b
    HMSET h a
    HMSET h a 1 b
    HSET h
    HGET h
    HMGET h
    HDEL h
    HGETALL
    HSETNX h a
    HEXISTS h
  `
  ),
  scenario(
    'WRONGTYPE',
    `
    SET s v
    HSET s a 1
    HGET s a
    HMGET s a
    HGETALL s
    HKEYS s
    HLEN s
    HDEL s a
    HEXISTS s a
    HSTRLEN s a
    HSETNX s a 1
    HINCRBY s a 1
    HINCRBYFLOAT s a 1
    HRANDFIELD s
    HSCAN s 0
  `
  ),
  scenario(
    'HINCRBY limits',
    `
    HINCRBY h n 5
    HINCRBY h n -10
    HSET h n 9223372036854775807
    HINCRBY h n 1
    HINCRBY h n -1
    HSET h n -9223372036854775808
    HINCRBY h n -1
    HSET h n abc
    HINCRBY h n 1
    HSET h n " 1"
    HINCRBY h n 1
    HSET h n 1.5
    HINCRBY h n 1
    HINCRBY h n abc
    HINCRBY h n 9223372036854775808
    HINCRBY h n
    HGET h n
  `
  ),
  scenario(
    'HINCRBYFLOAT formatting',
    `
    HINCRBYFLOAT h f 0.1
    HINCRBYFLOAT h f 0.2
    HINCRBYFLOAT h f 3e2
    HINCRBYFLOAT h f -300.3
    HSET h f 1e17
    HINCRBYFLOAT h f 0.5
    HSET h f 10.50
    HINCRBYFLOAT h f 0
    HINCRBYFLOAT h f inf
    HINCRBYFLOAT h f nan
    HINCRBYFLOAT h f abc
    HSET h f abc
    HINCRBYFLOAT h f 1
    HSET h f " 1"
    HINCRBYFLOAT h f 1
    HGETALL h
  `
  ),
  scenario(
    'HRANDFIELD',
    `
    HRANDFIELD missing
    HRANDFIELD missing 5
    HRANDFIELD missing 5 WITHVALUES
    HSET h a 1
    HRANDFIELD h ~exact
    HRANDFIELD h 5 ~exact
    HRANDFIELD h -3 ~exact
    HRANDFIELD h -2 WITHVALUES ~exact
    HRANDFIELD h 0
    HSET h b 2 c 3
    HRANDFIELD h 2
    HRANDFIELD h 10 ~unordered
    HRANDFIELD h 10 WITHVALUES ~pairs
    HRANDFIELD h -10
    HRANDFIELD h abc
    HRANDFIELD h 1 BOGUS
    HRANDFIELD h -9223372036854775808
    HRANDFIELD h -9223372036854775807 WITHVALUES
  `
  )
]);
