import assert from 'node:assert/strict';
import test from 'node:test';
import { respArray, respBulk, respDouble, respInt, respMap, RESP_NULL } from '../resp/codec.js';
import { toBytes, toJson } from './bytes.js';

test('every reply survives being sent as JSON', () => {
  const values = (reply: Parameters<typeof toJson>[0]) => JSON.parse(JSON.stringify(toJson(reply))).value;
  assert.equal(values(respInt(3n)), 3);
  assert.equal(values(respInt(9223372036854775807n)), '9223372036854775807');
  assert.equal(values(respBulk(toBytes('é ⛏'))), 'é ⛏');
  assert.equal(values(RESP_NULL), null);
  assert.equal(values(respDouble(Infinity)), 'Infinity');
  assert.deepEqual(values(respArray([respInt(1n), respArray([respBulk('a')])])), [
    { kind: 'integer', value: 1 },
    { kind: 'array', value: [{ kind: 'bulk', value: 'a' }] }
  ]);
  assert.deepEqual(values(respMap([[respBulk('k'), respInt(2n)]])), [{ kind: 'bulk', value: 'k' }, { kind: 'integer', value: 2 }]);
});
