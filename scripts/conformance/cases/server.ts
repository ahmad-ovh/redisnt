import { family, scenario } from '../lib/scenario.js';

export default family('server', [
  scenario(
    'connection',
    `
    PING
    PING hello
    PING a b
    ECHO "a\\x00b"
    ECHO
    ECHO a b
    SELECT 0
    SELECT 1
    SELECT 16
    SELECT -1
    SELECT abc
    SELECT
    NOSUCHCOMMAND
    NOSUCHCOMMAND a b "c d"
    "" a
    NOSUCHCOMMAND aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa b
    AUTH password
    AUTH user password
    AUTH default anything
    AUTH
    RESET
    QUIT
    PING
  `
  ),
  scenario(
    'databases are separate',
    `
    SET k zero
    SELECT 3
    GET k
    SET k three
    DBSIZE
    MOVE k 0
    MOVE k 4
    SELECT 4
    GET k
    SWAPDB 0 4
    GET k
    SELECT 0
    GET k
    COPY k k2 DB 5
    SELECT 5
    KEYS *
    FLUSHDB
    SELECT 0
    DBSIZE
    SWAPDB 0 99
    SWAPDB a 1
    SWAPDB 0
  `
  ),
  scenario(
    'CLIENT',
    `
    CLIENT ID
    CLIENT GETNAME
    CLIENT SETNAME conn
    CLIENT GETNAME
    CLIENT SETNAME "with space"
    CLIENT SETNAME ""
    CLIENT GETNAME
    CLIENT INFO
    CLIENT LIST
    CLIENT LIST TYPE normal
    CLIENT LIST TYPE bogus
    CLIENT NO-EVICT on
    CLIENT NO-EVICT bogus
    CLIENT REPLY ON
    CLIENT REPLY BOGUS
    CLIENT GETREDIR
    CLIENT TRACKINGINFO
    CLIENT KILL 1.2.3.4:5
    CLIENT KILL ID 999999
    CLIENT KILL TYPE bogus
    CLIENT PAUSE 0
    CLIENT PAUSE abc
    CLIENT UNPAUSE
    CLIENT BOGUS
    CLIENT
    CLIENT HELP
  `
  ),
  scenario(
    'CONFIG',
    `
    CONFIG GET maxmemory
    CONFIG GET hash-max-listpack-entries
    CONFIG GET hash-max-*-entries
    CONFIG GET nosuchparameter
    CONFIG GET databases
    CONFIG GET appendonly save
    CONFIG SET hash-max-listpack-entries 100
    CONFIG GET hash-max-listpack-entries
    CONFIG SET hash-max-listpack-entries 128
    CONFIG SET hash-max-listpack-entries abc
    CONFIG SET nosuchparameter 1
    CONFIG SET maxmemory-policy bogus
    CONFIG SET maxmemory
    CONFIG RESETSTAT
    CONFIG REWRITE
    CONFIG GET
    CONFIG BOGUS
    CONFIG HELP
  `
  ),
  scenario(
    'COMMAND',
    `
    COMMAND COUNT
    COMMAND INFO get
    COMMAND INFO set nosuch lpush
    COMMAND INFO eval xadd zunionstore
    COMMAND GETKEYS SET k v
    COMMAND GETKEYS MSET a 1 b 2
    COMMAND GETKEYS EVAL "return 1" 2 a b c
    COMMAND GETKEYS ZUNIONSTORE d 2 a b
    COMMAND GETKEYS XREAD STREAMS a b 0 0
    COMMAND GETKEYS PING
    COMMAND GETKEYS NOSUCH
    COMMAND GETKEYS
    COMMAND GETKEYSANDFLAGS SET k v
    COMMAND LIST
    COMMAND LIST FILTERBY PATTERN x*
    COMMAND LIST FILTERBY ACLCAT geo
    COMMAND DOCS nosuch
    COMMAND DOCS get
    COMMAND BOGUS
  `
  ),
  scenario(
    'introspection and administration',
    `
    TIME
    INFO
    INFO server
    INFO nosuchsection
    DBSIZE
    LASTSAVE
    MEMORY USAGE missing
    SET k v
    MEMORY USAGE k
    MEMORY BOGUS
    MEMORY HELP
    SLOWLOG LEN x
    SLOWLOG RESET
    SLOWLOG GET 0
    SLOWLOG GET -2
    SLOWLOG BOGUS
    SLOWLOG HELP
    LATENCY RESET
    LATENCY LATEST
    LATENCY HISTORY event
    LATENCY BOGUS
    ACL WHOAMI
    ACL USERS
    ACL CAT
    ACL CAT geo
    ACL CAT bogus
    ACL GENPASS
    ACL GENPASS 5
    ACL GENPASS -5
    ACL GETUSER nobody
    ACL DELUSER default
    ACL LOG RESET
    ACL BOGUS
    REPLICAOF NO ONE
    ROLE
    READONLY
    READWRITE
    ASKING
    CLUSTER INFO
    DEBUG
    MODULE LIST
    MONITOR x
    LOLWUT VERSION 5 1 1 1
    SAVE x
    BGSAVE x
    FAILOVER ABORT
    PSYNC
  `
  )
]);
