import crypto from 'node:crypto';
import { buildRoomBlueprint, type CapacitySnapshot } from '@redisnt/shared';
import type { EngineConfig } from '../config.js';
import { RedisDatabase } from '../redis/databaseInstance.js';
import type { PhysicalStorageDriver } from '../storage/storageInterface.js';
import { CapacityError, RateLimitError } from './security.js';

interface SessionRecord {
  sessionId: string;
  dbId: string;
  ownerIp: string;
  createdAt: number;
  lastSeenAt: number;
}

/**
 * Manages anonymous visitor sessions, isolated database regions on the world grid,
 * strict ownership enforcement, capacity accounting, cold discovery/reconstruction,
 * and daily expiration cleanup.
 */
export class DatabaseManager {
  private readonly config: EngineConfig;
  private readonly driver: PhysicalStorageDriver;
  private readonly databases = new Map<string, RedisDatabase>();
  private readonly dbOwners = new Map<string, { sessionId: string; ownerIp: string }>();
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

  isSessionOwner(sessionId: string | null | undefined, dbId: string): boolean {
    if (!sessionId) return false;
    const owner = this.dbOwners.get(dbId);
    if (owner && owner.sessionId === sessionId) return true;
    const rec = this.sessions.get(sessionId);
    return rec?.dbId === dbId;
  }

  countActiveDatabasesForIp(ownerIp: string): number {
    let count = 0;
    for (const [dbId, owner] of this.dbOwners) {
      const db = this.databases.get(dbId);
      if (db && db.status !== 'expired' && owner.ownerIp === ownerIp) {
        count++;
      }
    }
    return count;
  }

  getCapacitySnapshot(): CapacitySnapshot {
    const maxDatabases = Math.max(
      1,
      Math.floor(this.config.mcMaxWorkers / Math.max(1, this.config.mcWorkersPerDb))
    );
    let activeDatabases = 0;
    for (const db of this.databases.values()) {
      if (db.status !== 'expired') activeDatabases++;
    }
    const pool = this.driver.getPoolCapacity?.() ?? {
      busyWorkers: activeDatabases * this.config.mcWorkersPerDb,
      maxWorkers: this.config.mcMaxWorkers,
      availableWorkers: Math.max(0, this.config.mcMaxWorkers - activeDatabases * this.config.mcWorkersPerDb)
    };
    const availableByPool = Math.floor(pool.availableWorkers / Math.max(1, this.config.mcWorkersPerDb));
    const availableByLimit = Math.max(0, maxDatabases - activeDatabases);
    const availableSlots = Math.min(availableByPool, availableByLimit);

    return {
      activeDatabases,
      maxDatabases,
      availableSlots,
      busyWorkers: pool.busyWorkers,
      maxWorkers: pool.maxWorkers,
      atCapacity: availableSlots <= 0
    };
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
   * Synchronously reserves a region & database record for `sessionId` after checking
   * per-IP active-DB limits and global worker pool capacity.
   * Returns `{ db, isNew }` so callers can kick off `db.provision()` cleanly.
   */
  reserveDatabaseForSession(
    sessionId: string,
    ownerIp: string
  ): { db: RedisDatabase; isNew: boolean } {
    const existing = this.getDatabaseForSession(sessionId);
    if (existing && existing.status !== 'expired') {
      return { db: existing, isNew: false };
    }

    // Prevent a single visitor clearing cookies from exhausting the global worker pool
    if (this.countActiveDatabasesForIp(ownerIp) >= this.config.rateLimitMaxDbsPerIp) {
      throw new RateLimitError(
        `You already have an active warehouse running from this network (limit: ${this.config.rateLimitMaxDbsPerIp}). Wait for it to expire or keep your session cookie.`,
        60,
        'IP_DB_LIMIT'
      );
    }

    // Atomic capacity check before allocating a region or spawning bots
    const cap = this.getCapacitySnapshot();
    if (cap.atCapacity) {
      throw new CapacityError();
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
    this.dbOwners.set(dbId, { sessionId, ownerIp });
    this.sessions.set(sessionId, {
      sessionId,
      dbId,
      ownerIp,
      createdAt: now,
      lastSeenAt: now
    });
    if (!this.defaultDbId) this.defaultDbId = dbId;

    return { db, isNew: true };
  }

  /**
   * Provisions a brand new isolated database in its own Minecraft region and associates it
   * with the visitor's anonymous session.
   */
  async createDatabaseForSession(sessionId: string, ownerIp = 'unknown'): Promise<RedisDatabase> {
    const { db, isNew } = this.reserveDatabaseForSession(sessionId, ownerIp);
    if (!isNew) return db;

    try {
      await db.provision();
      return db;
    } catch (err) {
      // Release failed reservation so it never leaks worker/region capacity
      this.cleanupFailedReservation(db.dbId, sessionId);
      throw err;
    }
  }

  cleanupFailedReservation(dbId: string, sessionId: string): void {
    const db = this.databases.get(dbId);
    if (!db) return;
    this.driver.releaseDbWorkers(dbId);
    this.databases.delete(dbId);
    this.dbOwners.delete(dbId);
    this.usedRegions.delete(db.regionIndex);
    const rec = this.sessions.get(sessionId);
    if (rec?.dbId === dbId) {
      this.sessions.delete(sessionId);
    }
    if (this.defaultDbId === dbId) {
      this.defaultDbId = this.databases.keys().next().value ?? null;
    }
  }

  /**
   * Cold-recovers an existing database region directly from Minecraft chests & barrels
   * (zero external state needed — reads the `meta-0` manifest + all 14 containers).
   */
  async recoverRegion(
    regionIndex: number,
    attachSessionId?: string,
    ownerIp = 'unknown'
  ): Promise<RedisDatabase> {
    // Check if already loaded
    for (const db of this.databases.values()) {
      if (db.regionIndex === regionIndex) {
        await db.reconstructFromMinecraft();
        if (attachSessionId) {
          this.dbOwners.set(db.dbId, { sessionId: attachSessionId, ownerIp });
          this.sessions.set(attachSessionId, {
            sessionId: attachSessionId,
            dbId: db.dbId,
            ownerIp,
            createdAt: Date.now(),
            lastSeenAt: Date.now()
          });
        }
        return db;
      }
    }

    const cap = this.getCapacitySnapshot();
    if (cap.atCapacity) {
      throw new CapacityError();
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

    try {
      await db.reconstructFromMinecraft();
    } catch (err) {
      this.driver.releaseDbWorkers(placeholderId);
      this.usedRegions.delete(regionIndex);
      throw err;
    }

    // Check if manifest in meta-0 contained the original dbId
    const metaContainer = db.getSnapshot().containers.find((c) => c.id === 'meta-0');
    const manifestSlot = metaContainer?.slots.find((s) => s.itemName === 'filled_map');
    let finalId = placeholderId;
    if (manifestSlot?.displayName.startsWith('DB Manifest: ')) {
      finalId = manifestSlot.displayName.replace('DB Manifest: ', '').trim() || placeholderId;
    }

    if (finalId !== placeholderId) {
      this.driver.reassignDbId?.(placeholderId, finalId);
      db.dbId = finalId;
    }

    const finalDb = db;
    this.databases.set(finalDb.dbId, finalDb);
    if (!this.defaultDbId) this.defaultDbId = finalDb.dbId;

    if (attachSessionId) {
      this.dbOwners.set(finalDb.dbId, { sessionId: attachSessionId, ownerIp });
      this.sessions.set(attachSessionId, {
        sessionId: attachSessionId,
        dbId: finalDb.dbId,
        ownerIp,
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
    this.dbOwners.delete(dbId);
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
