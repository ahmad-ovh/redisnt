import { ArgumentError, LuaError, RaisedError } from '../errors.js';
import type { Interpreter } from '../interpreter.js';
import type { LuaTable } from '../table.js';
import { HostFunction, LuaClosure, LuaFunction, LuaThread, type LuaValue } from '../value.js';
import { createLibrary } from './args.js';

export function createCoroutineLibrary(vm: Interpreter): LuaTable {
  const library = createLibrary({
    create: (args) => [new LuaThread(checkBody(args))],
    resume(args) {
      const thread = checkThread(args);
      try {
        return [true, ...vm.resume(thread, args.slice(1))];
      } catch (error) {
        if (error instanceof LuaError) return [false, error.value];
        throw error;
      }
    },
    running() {
      const thread = vm.currentThread;
      return [thread.body === undefined ? undefined : thread];
    },
    status: (args) => [checkThread(args).status],
    wrap(args) {
      const thread = new LuaThread(checkBody(args));
      const resume = new HostFunction('wrap', (values) => {
        try {
          return vm.resume(thread, values);
        } catch (error) {
          // The position of the resuming call goes in front of the one from the coroutine.
          if (error instanceof LuaError && typeof error.value === 'string') throw new RaisedError(error.value);
          throw error;
        }
      });
      return [resume];
    },
    yield() {
      // The VM carries out every yield that is possible, so only the others get here.
      throw new LuaError('attempt to yield across metamethod/C-call boundary');
    }
  });
  vm.yieldFunction = library.get('yield') as HostFunction;
  return library;
}

function checkBody(args: LuaValue[]): LuaFunction {
  const [body] = args;
  if (body instanceof LuaClosure) return body;
  throw new ArgumentError(1, 'Lua function expected');
}

function checkThread(args: LuaValue[]): LuaThread {
  const [thread] = args;
  if (thread instanceof LuaThread) return thread;
  throw new ArgumentError(1, 'coroutine expected');
}
