import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeRecordFromNbt,
  encodeRecordToItem,
  type StoredRecordEnvelope
} from './itemCodec.js';

test('encodes and decodes normal string as Paper', () => {
  const env: StoredRecordEnvelope = {
    v: 1,
    kind: 'string',
    key: 'username',
    type: 'string',
    value: 'Ahmad',
    exp: null,
    rev: 1
  };
  const item = encodeRecordToItem(env);
  assert.equal(item.itemName, 'paper');
  assert.equal(item.count, 1);

  const decoded = decodeRecordFromNbt(item.itemName, item.nbtData);
  assert.deepEqual(decoded.envelope, env);
});

test('encodes integer string as Gold Nugget with matching stack count', () => {
  const env: StoredRecordEnvelope = {
    v: 1,
    kind: 'string',
    key: 'visits',
    type: 'string',
    value: '17',
    exp: null,
    rev: 2
  };
  const item = encodeRecordToItem(env);
  assert.equal(item.itemName, 'gold_nugget');
  assert.equal(item.count, 17);

  const decoded = decodeRecordFromNbt(item.itemName, item.nbtData);
  assert.deepEqual(decoded.envelope, env);
});

test('encodes large overflow string as Book & Quill (writable_book)', () => {
  const bigValue = 'Redisnt-Minecraft-Storage-'.repeat(250);
  const env: StoredRecordEnvelope = {
    v: 1,
    kind: 'overflow_book',
    key: 'large_doc',
    type: 'string',
    value: bigValue,
    exp: null,
    rev: 3
  };
  const item = encodeRecordToItem(env);
  assert.equal(item.itemName, 'writable_book');

  const decoded = decodeRecordFromNbt(item.itemName, item.nbtData);
  assert.equal(decoded.envelope?.value, bigValue);
  assert.equal(decoded.envelope?.key, 'large_doc');
});
