import { family, scenario } from '../lib/scenario.js';

export default family('scripting', [
  scenario(
    'conversion of Lua values to replies',
    `
    EVAL "return 1" 0
    EVAL "return 3.99" 0
    EVAL "return -3.99" 0
    EVAL "return 'text'" 0
    EVAL "return true" 0
    EVAL "return false" 0
    EVAL "return nil" 0
    EVAL "return" 0
    EVAL "return {1,2,3,'four',{5,'six'}}" 0
    EVAL "return {1,2,nil,4}" 0
    EVAL "return {}" 0
    EVAL "return {ok='fine'}" 0
    EVAL "return {err='MY broken'}" 0
    EVAL "return {err='broken'}" 0
    EVAL "return {double=3.5}" 0
    EVAL "return {a=1}" 0
    EVAL "return redis.status_reply('YES')" 0
    EVAL "return redis.error_reply('NO')" 0
    EVAL "return redis.error_reply('MY NO')" 0
    EVAL "return 'a\\\\0b'" 0
    EVAL "return {1,false,true}" 0
    EVAL "return 9007199254740993" 0
    EVAL "return tostring(1e15)" 0
    EVAL "return tostring(0.1)" 0
  `
  ),
  scenario(
    'KEYS and ARGV',
    `
    EVAL "return {KEYS[1],KEYS[2],ARGV[1],ARGV[2],#KEYS,#ARGV}" 2 a b c d
    EVAL "return {KEYS[1],ARGV[1]}" 0
    EVAL "return ARGV[1]" 0 ""
    EVAL "return 1" 1
    EVAL "return 1" -1
    EVAL "return 1" abc
    EVAL "return 1"
    EVAL
  `
  ),
  scenario(
    'calling commands',
    `
    EVAL "return redis.call('SET',KEYS[1],ARGV[1])" 1 k v
    EVAL "return redis.call('GET',KEYS[1])" 1 k
    EVAL "return redis.call('GET','missing')" 0
    EVAL "return redis.call('GET','missing') == false" 0
    EVAL "return redis.call('INCR','n')" 0
    EVAL "redis.call('RPUSH','l',1,2,3) return redis.call('LRANGE','l',0,-1)" 0
    EVAL "return redis.call('INCR','k')" 0
    EVAL "return redis.pcall('INCR','k')" 0
    EVAL "local r = redis.pcall('INCR','k') return r.err" 0
    EVAL "local r = redis.pcall('LPUSH','k','x') return r['err']" 0
    EVAL "return redis.call('SET','k','v')['ok']" 0
    EVAL "return redis.call('LPUSH','k','x')" 0
    EVAL "return redis.call('NOSUCH')" 0
    EVAL "return redis.pcall('NOSUCH')" 0
    EVAL "return redis.call('GET')" 0
    EVAL "return redis.call()" 0
    EVAL "return redis.call('SUBSCRIBE','c')" 0
    EVAL "return redis.call('BLPOP','nolist',0)" 0
    EVAL "return redis.call('SET','k',{})" 0
    EVAL "return redis.call('ECHO',12.5)" 0
    EVAL "return type(redis.call('TTL','k'))" 0
    EVAL "redis.call('SET','before','1') redis.call('INCR','k')" 0
    GET before
    EVAL "redis.call('SELECT',0) return redis.call('DBSIZE')" 0
  `
  ),
  scenario(
    'errors',
    `
    EVAL "return (" 0
    EVAL "error('boom')" 0
    EVAL "error({err='MY boom'})" 0
    EVAL "return undefined_variable" 0
    EVAL "x = 1" 0
    EVAL "local t = nil return t.x" 0
    EVAL "return 1 + {}" 0
    EVAL "return 'a' < 1" 0
    EVAL "return print" 0
    EVAL "return require('os')" 0
    EVAL "return os.time()" 0
    EVAL "return type(os.clock)" 0
    EVAL "return loadfile" 0
  `
  ),
  scenario(
    'libraries',
    `
    EVAL "return redis.sha1hex('')" 0
    EVAL "return redis.sha1hex()" 0
    EVAL "return cjson.encode({1,2,3})" 0
    EVAL "return cjson.encode({a=1.5})" 0
    EVAL "return cjson.encode({})" 0
    EVAL "return cjson.encode({1,'x',true,cjson.null})" 0
    EVAL "return cjson.decode(ARGV[1])['a'][2]" 0 '{"a":[1,"two"]}'
    EVAL "return cjson.decode(ARGV[1])" 0 'nope'
    EVAL "return cmsgpack.unpack(cmsgpack.pack({1,2,3}))" 0
    EVAL "return cmsgpack.pack('abc')" 0
    EVAL "return struct.pack('>I2', 258)" 0
    EVAL "return struct.unpack('>I2', ARGV[1])" 0 "\\x01\\x02"
    EVAL "return bit.band(12, 10)" 0
    EVAL "return bit.tohex(255)" 0
    EVAL "return string.format('%05.2f|%s|%q', 3.14159, 'x', 'y')" 0
    EVAL "return string.gsub('hello world', 'o', '0')" 0
    EVAL "return {string.find('hello', 'l+')}" 0
    EVAL "return string.rep('ab', 3)" 0
    EVAL "return table.concat({1,2,3}, '-')" 0
    EVAL "local t = {3,1,2} table.sort(t) return t" 0
    EVAL "return {math.floor(3.7), math.max(1,5,2)}" 0
    EVAL "return tonumber('0x10')" 0
    EVAL "return {pcall(function() error('x') end)}" 0
    EVAL "return _VERSION" 0
    EVAL "return redis.REDIS_VERSION" 0
    EVAL "return redis.log(redis.LOG_DEBUG, 'x')" 0
    EVAL "return redis.setresp(3)" 0
    EVAL "return redis.setresp(4)" 0
  `
  ),
  scenario(
    'script cache',
    `
    SCRIPT FLUSH
    EVALSHA e0e1f9fabfc9d4800c877a703b823ac0578ff8db 0
    SCRIPT EXISTS e0e1f9fabfc9d4800c877a703b823ac0578ff8db nope
    SCRIPT LOAD "return 1"
    EVALSHA e0e1f9fabfc9d4800c877a703b823ac0578ff8db 0
    EVALSHA E0E1F9FABFC9D4800C877A703B823AC0578FF8DB 0
    EVALSHA_RO e0e1f9fabfc9d4800c877a703b823ac0578ff8db 0
    SCRIPT EXISTS e0e1f9fabfc9d4800c877a703b823ac0578ff8db
    EVALSHA short 0
    SCRIPT LOAD "return ("
    SCRIPT FLUSH ASYNC
    SCRIPT FLUSH SYNC
    SCRIPT FLUSH BOGUS
    SCRIPT EXISTS e0e1f9fabfc9d4800c877a703b823ac0578ff8db
    SCRIPT KILL
    SCRIPT EXISTS
    SCRIPT LOAD
    SCRIPT BOGUS
    SCRIPT
    SCRIPT HELP
  `
  ),
  scenario(
    'read only scripts and flags',
    `
    SET k v
    EVAL_RO "return redis.call('GET','k')" 0
    EVAL_RO "return redis.call('SET','k','w')" 0
    EVAL_RO "return redis.pcall('SET','k','w')" 0
    EVAL "#!lua flags=no-writes\\nreturn redis.call('SET','k','w')" 0
    EVAL "#!lua flags=no-writes\\nreturn redis.call('GET','k')" 0
    EVAL "#!lua\\nreturn 5" 0
    EVAL "#!python\\nreturn 5" 0
    EVAL "#!lua flags=bogus\\nreturn 5" 0
    GET k
  `
  ),
  scenario(
    'scripts in transactions',
    `
    MULTI
    EVAL "return redis.call('SET','k','1')" 0
    EVAL "return redis.call('INCR','k')" 0
    EXEC
    WATCH k
    b> EVAL "return redis.call('INCR','k')" 0
    MULTI
    PING
    EXEC
  `
  ),
  scenario(
    'functions',
    `
    FUNCTION FLUSH
    FUNCTION LIST
    FUNCTION LOAD "#!lua name=lib\\nredis.register_function('echo', function(keys, args) return args[1] end)\\nredis.register_function{function_name='ro', callback=function() return redis.call('GET','k') end, flags={'no-writes'}}"
    FUNCTION LOAD "#!lua name=lib\\nredis.register_function('echo', function(keys, args) return args[1] end)"
    FUNCTION LOAD REPLACE "#!lua name=lib\\nredis.register_function('echo', function(keys, args) return {keys[1], args[1]} end)"
    FCALL echo 1 k v
    FCALL echo 0
    FCALL missing 0
    FCALL echo abc
    FCALL_RO echo 0
    FUNCTION LIST
    FUNCTION LIST LIBRARYNAME li*
    FUNCTION LIST WITHCODE
    FUNCTION LOAD "no header"
    FUNCTION LOAD "#!lua name=empty\\nreturn 1"
    FUNCTION LOAD "#!lua name=bad-name\\nreturn 1"
    FUNCTION DELETE lib
    FUNCTION DELETE lib
    FUNCTION STATS
    FUNCTION KILL
    FUNCTION FLUSH ASYNC
    FUNCTION FLUSH BOGUS
    FUNCTION BOGUS
  `
  )
]);
