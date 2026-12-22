import crypto from 'node:crypto';
import { buildRoomBlueprint } from '@redisnt/shared';
import type { EngineConfig } from '../config.js';
import { RedisDatabase } from '../redis/databaseInstance.js';
import type { PhysicalStorageDriver } from '../storage/storageInterface.js';

interface SessionRecord {
  sessionId: string;
  dbId: string;
  createdAt: number;
  lastSeenAt: number;
}

/**
 * Manages anonymous visitor sessions, isolated database regions on the world grid,
 * cold discovery/reconstruction of existing regions from Minecraft, and daily expiration cleanup.
 */
export class DatabaseManager {
  private readonly config: EngineConfig;
  private readonly driver: PhysicalStorageDriver;
  private readonly databases = new Map<string, RedisDatabase>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly usedRegions = new Set<number>();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private defaultDbId: string | null = null;

  constructor(config: EngineConfig, driver: PhysicalStorageDriver) {
    this.config = config;
    this.driver = driver;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredDatabases();
    }, config.cleanupIntervalMs);
    this.cleanupTimer.unref();
  }

  stop(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  private allocateRegionIndex(): number {
    let idx = 0;
    while (this.usedRegions.has(idx)) idx++;
    this.usedRegions.add(idx);
    return idx;
  }

  getDatabase(dbId: string): RedisDatabase | undefined {
    return this.databases.get(dbId);
  }

  getDatabaseForSession(sessionId: string): RedisDatabase | undefined {
    const rec = this.sessions.get(sessionId);
    if (!rec) return undefined;
    rec.lastSeenAt = Date.now();
    return this.databases.get(rec.dbId);
  }

  listDatabases(): Array<{
    dbId: string;
    regionIndex: number;
    status: string;
    createdAt: number;
    expiresAt: number;
    keyCount: number;
  }> {
    return Array.from(this.databases.values()).map((db) => ({
      dbId: db.dbId,
      regionIndex: db.regionIndex,
      status: db.status,
      createdAt: db.createdAt,
      expiresAt: db.expiresAt,
      keyCount: db.getKeySummaries().length
    }));
  }

  getDefaultDatabase(): RedisDatabase | undefined {
    if (this.defaultDbId && this.databases.has(this.defaultDbId)) {
      return this.databases.get(this.defaultDbId);
    }
    return this.databases.values().next().value;
  }

  /**
   * Provisions a brand new isolated database in its own Minecraft region and associates it
   * with the visitor's anonymous session.
   */
  async createDatabaseForSession(sessionId: string): Promise<RedisDatabase> {
    const existing = this.getDatabaseForSession(sessionId);
    if (existing && existing.status !== 'expired') {
      return existing;
    }

    const regionIndex = this.allocateRegionIndex();
    const dbId = `db-${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const expiresAt = now + this.config.dbTtlHours * 3600 * 1000;
    const blueprint = buildRoomBlueprint(
      regionIndex,
      this.config.mcWorldBase,
      this.config.mcRegionSpacing
    );

    const db = new RedisDatabase({
      dbId,
      regionIndex,
      blueprint,
      createdAt: now,
      expiresAt,
      driver: this.driver
    });

    this.databases.set(dbId, db);
    this.sessions.set(sessionId, {
      sessionId,
      dbId,
      createdAt: now,
      lastSeenAt: now
    });
    if (!this.defaultDbId) this.defaultDbId = dbId;

    await db.provision();
    return db;
  }

  /**
   * Cold-recovers an existing database region directly from Minecraft chests & barrels
   * (zero external state needed — reads the `meta-0` manifest + all 14 containers).
   */
  async recoverRegion(regionIndex: number, attachSessionId?: string): Promise<RedisDatabase> {
    // Check if already loaded
    for (const db of this.databases.values()) {
      if (db.regionIndex === regionIndex) {
        await db.reconstructFromMinecraft();
        if (attachSessionId) {
          this.sessions.set(attachSessionId, {
            sessionId: attachSessionId,
            dbId: db.dbId,
            createdAt: Date.now(),
            lastSeenAt: Date.now()
          });
        }
        return db;
      }
    }

    this.usedRegions.add(regionIndex);
    const blueprint = buildRoomBlueprint(
      regionIndex,
      this.config.mcWorldBase,
      this.config.mcRegionSpacing
    );

    // Temporary dbId until manifest in meta-0 is read from Minecraft
    const placeholderId = `recovered-r${regionIndex}`;
    const now = Date.now();
    const db = new RedisDatabase({
      dbId: placeholderId,
      regionIndex,
      blueprint,
      createdAt: now,
      expiresAt: now + this.config.dbTtlHours * 3600 * 1000,
      driver: this.driver
    });

    await db.reconstructFromMinecraft();

    // Check if manifest in meta-0 contained the original dbId
    const metaContainer = db.getSnapshot().containers.find((c) => c.id === 'meta-0');
    const manifestSlot = metaContainer?.slots.find((s) => s.itemName === 'filled_map');
    let finalId = placeholderId;
    if (manifestSlot?.displayName.startsWith('DB Manifest: ')) {
      finalId = manifestSlot.displayName.replace('DB Manifest: ', '').trim() || placeholderId;
    }

    // Re-register under finalId if recovered
    const finalDb =
      finalId === placeholderId
        ? db
        : new RedisDatabase({
            dbId: finalId,
            regionIndex,
            blueprint,
            createdAt: db.createdAt,
            expiresAt: db.expiresAt,
            driver: this.driver
          });

    if (finalDb !== db) {
      await finalDb.reconstructFromMinecraft();
    }

    this.databases.set(finalDb.dbId, finalDb);
    if (!this.defaultDbId) this.defaultDbId = finalDb.dbId;

    if (attachSessionId) {
      this.sessions.set(attachSessionId, {
        sessionId: attachSessionId,
        dbId: finalDb.dbId,
        createdAt: now,
        lastSeenAt: now
      });
    }

    return finalDb;
  }

  /**
   * Destroys and reclaims a single database region in Minecraft without disturbing other users.
   */
  async destroyDatabase(dbId: string): Promise<boolean> {
    const db = this.databases.get(dbId);
    if (!db) return false;
    db.status = 'expired';
    await this.driver.reclaimRegion(dbId, db.blueprint);
    this.databases.delete(dbId);
    this.usedRegions.delete(db.regionIndex);
    for (const [sid, rec] of this.sessions) {
      if (rec.dbId === dbId) this.sessions.delete(sid);
    }
    if (this.defaultDbId === dbId) {
      this.defaultDbId = this.databases.keys().next().value ?? null;
    }
    return true;
  }

  async cleanupExpiredDatabases(): Promise<number> {
    const now = Date.now();
    let cleaned = 0;
    for (const db of Array.from(this.databases.values())) {
      if (now >= db.expiresAt) {
        console.log(`[db-manager] Reclaiming expired database ${db.dbId} (region #${db.regionIndex})`);
        await this.destroyDatabase(db.dbId);
        cleaned++;
      }
    }
    return cleaned;
  }
}
