import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { compile, createState, HostAbort, hostFunction, LuaError, recordTable } from './index.js';
import { describeSnippet, splitCorpus } from './testing/harness.js';

const corpus = new URL('./testing/corpus/', import.meta.url);
const expected = new URL('./testing/expected/', import.meta.url);

for (const file of fs.readdirSync(corpus)) {
  test(`matches the results recorded from Redis 7.0.15: ${file}`, () => {
    const snippets = splitCorpus(fs.readFileSync(new URL(file, corpus), 'latin1'));
    const results = JSON.parse(fs.readFileSync(new URL(file.replace('.lua', '.json'), expected), 'utf8')) as string[];
    assert.equal(results.length, snippets.length);
    snippets.forEach((snippet, i) => assert.equal(describeSnippet(snippet), results[i], snippet));
  });
}

test('a HostAbort passes through pcall, xpcall and coroutines, and the state survives', () => {
  class NeedsData extends HostAbort {}
  const redis = recordTable({
    call: () => {
      throw new NeedsData();
    }
  });
  const state = createState({ globals: { redis } });
  for (const source of [
    'return pcall(redis.call)',
    'return xpcall(redis.call, function() end)',
    'return coroutine.resume(coroutine.create(function() pcall(redis.call) end))'
  ]) {
    assert.throws(() => state.call(compile(source)), NeedsData);
  }
  assert.deepEqual(state.call(compile('return 1 + 1')), [2]);
});

test('an endless loop can be interrupted, even inside pcall', () => {
  class Killed extends HostAbort {}
  for (const loop of ['while true do end', 'repeat until false', 'local function f() return f() end f()']) {
    const state = createState({
      interruptInterval: 1000,
      onInterrupt: () => {
        throw new Killed();
      }
    });
    assert.throws(() => state.call(compile(`pcall(function() ${loop} end)`)), Killed);
  }
});

test('host functions receive arguments and errors carry their line', () => {
  const state = createState({ globals: { add: hostFunction('add', ([a, b]) => [Number(a) + Number(b)]) } });
  assert.deepEqual(state.call(compile('return add(...)'), [2, 3]), [5]);
  assert.throws(
    () => state.call(compile('\nerror("boom")')),
    (error) => error instanceof LuaError && error.value === 'user_script:2: boom' && error.line === 2
  );
});

test('runaway recursion is a Lua error', () => {
  const [ok, message] = createState().call(compile('local function f() return 1 + f() end return pcall(f)'));
  assert.deepEqual([ok, message], [false, 'user_script:1: stack overflow']);
});
