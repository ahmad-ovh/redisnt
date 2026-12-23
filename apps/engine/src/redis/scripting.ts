/** Scripts by SHA1, for EVALSHA. Like real Redis, the cache does not survive a restart. */
export class ScriptCache {
  private readonly sources = new Map<string, string>();

  get(sha: string): string | undefined {
    return this.sources.get(sha.toLowerCase());
  }

  add(sha: string, source: string): void {
    this.sources.set(sha, source);
  }

  flush(): void {
    this.sources.clear();
  }
}
