import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeResp,
  encodeRespCommand,
  formatRespForHuman,
  parseCliCommand,
  RESP_NULL,
  RESP_OK,
  respArray,
  respBulk,
  respError,
  respInt,
  RespStreamParser
} from './codec.js';

test('RESP2 encoder handles all types', () => {
  assert.equal(encodeResp(RESP_OK), '+OK\r\n');
  assert.equal(encodeResp(respError('ERR boom')), '-ERR boom\r\n');
  assert.equal(encodeResp(respInt(42)), ':42\r\n');
  assert.equal(encodeResp(respBulk('Ahmad')), '$5\r\nAhmad\r\n');
  assert.equal(encodeResp(RESP_NULL), '$-1\r\n');
  assert.equal(encodeRespCommand(['SET', 'k', 'v']), '*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$1\r\nv\r\n');
});

test('RespStreamParser handles chunked frames, pipelining, and inline commands', () => {
  const parser = new RespStreamParser();
  const cmd1 = encodeRespCommand(['SET', 'greeting', 'hello world']);
  const cmd2 = encodeRespCommand(['GET', 'greeting']);
  const combined = Buffer.from(cmd1 + cmd2 + 'PING\r\n', 'utf8');

  const out: string[][] = [];
  for (let i = 0; i < combined.length; i += 4) {
    out.push(...parser.push(combined.subarray(i, i + 4)));
  }

  assert.deepEqual(out, [
    ['SET', 'greeting', 'hello world'],
    ['GET', 'greeting'],
    ['PING']
  ]);
});

test('CLI tokenizer handles quotes and escapes', () => {
  assert.deepEqual(parseCliCommand('SET user "Ahmad Ali" EX 60'), ['SET', 'user', 'Ahmad Ali', 'EX', '60']);
  assert.deepEqual(parseCliCommand("HSET profile bio 'Software Engineer'"), [
    'HSET',
    'profile',
    'bio',
    'Software Engineer'
  ]);
  assert.equal(formatRespForHuman(respArray([respBulk('a'), respInt(2)])), '1) "a"\n2) (integer) 2');
});
