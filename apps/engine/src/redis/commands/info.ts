import { respVerbatim, type RespValue } from '../../resp/codec.js';
import { cpuUsage, memoryUsage, platform, processId } from '../processStats.js';
import { REDIS_VERSION } from './connection.js';
import type { CommandContext } from './spec.js';

type Fields = Record<string, string | number>;
type Section = (ctx: CommandContext) => Fields;

const DAY_SECONDS = 86_400;

function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  const power = Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return `${(bytes / 1024 ** power).toFixed(2)}${'BKMG'[power]}`;
}

function serverSection({ server, now }: CommandContext): Fields {
  const uptime = Math.floor((now - server.startedAt) / 1000);
  return {
    redis_version: REDIS_VERSION,
    redis_git_sha1: '00000000',
    redis_git_dirty: 0,
    redis_build_id: 'redisnt',
    redis_mode: 'standalone',
    os: platform,
    arch_bits: 64,
    multiplexing_api: 'node',
    process_id: processId,
    run_id: server.runId,
    tcp_port: server.config.get('port') ?? 6379,
    server_time_usec: now * 1000,
    uptime_in_seconds: uptime,
    uptime_in_days: Math.floor(uptime / DAY_SECONDS),
    hz: 10,
    configured_hz: 10
  };
}

function memorySection({ server }: CommandContext): Fields {
  const { heapUsed, rss } = memoryUsage();
  const limit = Number(server.config.get('maxmemory'));
  return {
    used_memory: heapUsed,
    used_memory_human: humanBytes(heapUsed),
    used_memory_rss: rss,
    used_memory_rss_human: humanBytes(rss),
    maxmemory: limit,
    maxmemory_human: humanBytes(limit),
    maxmemory_policy: server.config.get('maxmemory-policy') ?? 'noeviction',
    mem_fragmentation_ratio: (rss / (heapUsed || 1)).toFixed(2),
    mem_allocator: 'minecraft'
  };
}

function cpuSection(): Fields {
  const { system, user } = cpuUsage();
  return { used_cpu_sys: (system / 1e6).toFixed(6), used_cpu_user: (user / 1e6).toFixed(6) };
}

function keyspaceSection({ ks }: CommandContext): Fields {
  const keys = [...ks.keys()];
  if (keys.length === 0) return {};
  ks.claim(keys, 'shared', false);
  const lifetimes = keys.flatMap((key) => {
    const expireAt = ks.peek(key)?.expireAt;
    return expireAt == null ? [] : [expireAt - ks.now];
  });
  const average = Math.round(lifetimes.reduce((sum, ms) => sum + ms, 0) / (lifetimes.length || 1));
  return { db0: `keys=${keys.length},expires=${lifetimes.length},avg_ttl=${average}` };
}

function minecraftSection({ server }: CommandContext): Fields {
  const { dbId, regionIndex, origin, backend, chests, workers, expiresAt } = server.describe();
  return { backend, room: dbId, region_index: regionIndex, room_origin: origin, chests, bots: workers.length, room_expires_at: expiresAt };
}

const SECTIONS: Record<string, Section> = {
  Server: serverSection,
  Clients: ({ server }) => ({
    connected_clients: server.sessions.size,
    cluster_connections: 0,
    maxclients: server.config.get('maxclients') ?? 0,
    blocked_clients: server.blockedClients,
    tracking_clients: 0
  }),
  Memory: memorySection,
  Persistence: ({ server }) => ({
    loading: 0,
    rdb_bgsave_in_progress: 0,
    rdb_last_save_time: Math.floor(server.lastSaveAt / 1000),
    rdb_last_bgsave_status: 'ok',
    aof_enabled: 0
  }),
  Stats: ({ server }) => ({
    total_commands_processed: server.stats.commands,
    expired_keys: server.stats.expired,
    evicted_keys: 0,
    keyspace_hits: server.stats.hits,
    keyspace_misses: server.stats.misses,
    pubsub_channels: server.pubsub.channels().length,
    pubsub_patterns: server.pubsub.patternCount()
  }),
  Replication: ({ server }) => ({
    role: 'master',
    connected_slaves: 0,
    master_failover_state: 'no-failover',
    master_replid: server.runId,
    master_repl_offset: 0
  }),
  CPU: cpuSection,
  Modules: () => ({}),
  Errorstats: () => ({}),
  Cluster: () => ({ cluster_enabled: 0 }),
  Keyspace: keyspaceSection,
  Minecraft: minecraftSection
};

const EVERYTHING = new Set(['all', 'default', 'everything']);

export function info(ctx: CommandContext): RespValue {
  const wanted = ctx.args.map((name) => name.toLowerCase());
  const all = wanted.length === 0 || wanted.some((name) => EVERYTHING.has(name));
  const shown = Object.entries(SECTIONS).filter(([name]) => all || wanted.includes(name.toLowerCase()));
  return respVerbatim(
    shown
      .map(([name, section]) => {
        const lines = Object.entries(section(ctx)).map(([field, value]) => `${field}:${value}\r\n`);
        return `# ${name}\r\n${lines.join('')}`;
      })
      .join('\r\n')
  );
}
