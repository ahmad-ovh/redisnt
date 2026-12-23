import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import cookieParser from 'cookie-parser';
import type { Request } from 'express';

export class CapacityError extends Error {
  readonly status = 503;
  readonly code = 'AT_CAPACITY';
  readonly retryAfterSec: number;

  constructor(
    message = 'All warehouses are currently in use — please retry in a moment.',
    retryAfterSec = 15
  ) {
    super(message);
    this.name = 'CapacityError';
    this.retryAfterSec = retryAfterSec;
  }
}

export class RateLimitError extends Error {
  readonly status = 429;
  readonly code: 'RATE_LIMITED' | 'IP_DB_LIMIT';
  readonly retryAfterSec: number;

  constructor(
    message: string,
    retryAfterSec = 30,
    code: 'RATE_LIMITED' | 'IP_DB_LIMIT' = 'RATE_LIMITED'
  ) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSec = retryAfterSec;
    this.code = code;
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates HTTP CORS & WebSocket `Origin` headers.
 * - Production (`isProduction=true`): strictly allows ONLY origins listed in `corsOrigin`.
 *   Never falls back to localhost/127.0.0.1 and never accepts `*` with credentials.
 * - Development (`isProduction=false`): also allows `http://localhost:*` and `http://127.0.0.1:*`.
 */
export function isOriginAllowed(
  origin: string | undefined,
  corsOrigin: string,
  isProduction: boolean,
  requireOrigin = false
): boolean {
  if (!origin) {
    return !requireOrigin && !isProduction ? true : !requireOrigin;
  }

  const allowed = corsOrigin
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s.length > 0 && s !== '*');

  const normalized = origin.trim().replace(/\/+$/, '');
  if (allowed.includes(normalized)) {
    return true;
  }

  if (!isProduction) {
    if (
      normalized.startsWith('http://localhost:') ||
      normalized === 'http://localhost' ||
      normalized.startsWith('http://127.0.0.1:') ||
      normalized === 'http://127.0.0.1'
    ) {
      return true;
    }
  }

  return false;
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

/**
 * Extracts and cryptographically verifies a `cookie-parser` signed cookie from a raw HTTP
 * `Cookie` header (used for WebSocket upgrade requests).
 */
export function extractSignedSessionFromCookieHeader(
  cookieHeader: string | undefined,
  cookieName: string,
  secret: string
): string | null {
  const cookies = parseCookieHeader(cookieHeader);
  const raw = cookies[cookieName];
  if (!raw) return null;
  const unsigned = cookieParser.signedCookie(raw, secret);
  if (typeof unsigned !== 'string' || unsigned.length < 16) {
    return null;
  }
  return unsigned;
}

export function getClientIp(req: Request | IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const first = Array.isArray(xff) ? xff[0] : xff?.split(',')[0];
    if (first && first.trim()) {
      return first.trim();
    }
  }
  const expressIp = (req as Request).ip;
  const remote = expressIp || req.socket?.remoteAddress || 'unknown';
  return remote.replace(/^::ffff:/, '');
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Memory-bounded sliding-window rate limiter (zero external dependencies).
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private opsSinceSweep = 0;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = Math.max(1, maxRequests);
    this.windowMs = Math.max(1000, windowMs);
  }

  consume(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key);
    const active = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, active);
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    active.push(now);
    this.buckets.set(key, active);

    this.opsSinceSweep++;
    if (this.opsSinceSweep >= 200) {
      this.opsSinceSweep = 0;
      this.sweep(cutoff);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSec: 0
    };
  }

  private sweep(cutoff: number): void {
    for (const [key, timestamps] of this.buckets) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }
}
