import assert from 'node:assert/strict';
import test from 'node:test';
import { addLongDoubles, formatLongDouble, parseLongDouble } from './longDouble.js';

const add = (a: string, b: string): string => formatLongDouble(addLongDoubles(parseLongDouble(a)!, parseLongDouble(b)!)!);

test('adds decimals without the noise of doubles', () => {
  assert.equal(add('0.1', '0.2'), '0.3');
  assert.equal(add('10.5', '0.1'), '10.6');
  assert.equal(add('5.0e3', '2.0e2'), '5200');
  assert.equal(add('-1.5', '1.5'), '0');
  assert.equal(add('1e17', '100'), '100000000000000100');
});

test('rejects what is not a finite number', () => {
  for (const raw of ['', '.', ' 1', '1 ', 'abc', 'nan', '1e5000', '1e999999999']) assert.equal(parseLongDouble(raw), null);
});
