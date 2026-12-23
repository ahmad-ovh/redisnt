/** An error reply for the client. The message starts with its Redis error code. */
export class RedisError extends Error {}

export const wrongType = () =>
  new RedisError('WRONGTYPE Operation against a key holding the wrong kind of value');
export const syntaxError = () => new RedisError('ERR syntax error');
export const notInteger = () => new RedisError('ERR value is not an integer or out of range');
export const notFloat = () => new RedisError('ERR value is not a valid float');
export const wrongArity = (command: string) =>
  new RedisError(`ERR wrong number of arguments for '${command.toLowerCase()}' command`);
export const outOfMemory = (where: string) =>
  new RedisError(`OOM command not allowed: ${where} has no free slots left`);
