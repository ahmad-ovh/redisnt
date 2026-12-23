import type {
  CapacitySnapshot,
  CommandTrace,
  ContainerSnapshot,
  DatabaseStateSnapshot,
  KeyRecordSummary
} from '@redisnt/shared';
import { DEMO_MODE, getDemoEngine, openDemoSocket, type EngineSocket } from './demo';
import type { DemoEngine } from '@engine/simulation/demoEngine';

const ENGINE_HTTP_URL =
  process.env.NEXT_PUBLIC_ENGINE_HTTP_URL || 'http://localhost:4000';

const ENGINE_WS_URL =
  process.env.NEXT_PUBLIC_ENGINE_WS_URL || 'ws://localhost:4000/ws';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSec?: number;
  readonly capacity?: CapacitySnapshot;

  constructor(
    message: string,
    opts: {
      status: number;
      code?: string;
      retryAfterSec?: number;
      capacity?: CapacitySnapshot;
    }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code ?? `HTTP_${opts.status}`;
    this.retryAfterSec = opts.retryAfterSec;
    this.capacity = opts.capacity;
  }
}

/** Runs a request against the in-browser demo engine, with the same errors as the HTTP API. */
async function callDemo<T>(request: (engine: DemoEngine) => Promise<T>): Promise<T> {
  try {
    return await request(await getDemoEngine());
  } catch (err) {
    const { status, code, retryAfterSec } = err as { status?: number; code?: string; retryAfterSec?: number };
    throw new ApiError(err instanceof Error ? err.message : String(err), {
      status: status ?? 500,
      code: code ?? 'INTERNAL_ERROR',
      retryAfterSec
    });
  }
}

/** Opens the live event stream for a database. */
export function openEngineSocket(dbId: string): EngineSocket {
  if (DEMO_MODE) return openDemoSocket(dbId);
  return new WebSocket(`${ENGINE_WS_URL}?dbId=${encodeURIComponent(dbId)}`);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }

  // Relies strictly on server-signed HttpOnly session cookies (no client-forged session headers)
  const res = await fetch(`${ENGINE_HTTP_URL}${path}`, {
    ...init,
    headers,
    credentials: 'include'
  });

  if (!res.ok) {
    let errText = `Request failed (HTTP ${res.status})`;
    let code: string | undefined;
    let retryAfterSec: number | undefined;
    let capacity: CapacitySnapshot | undefined;

    const retryHeader = res.headers.get('Retry-After');
    if (retryHeader) {
      const parsed = Number.parseInt(retryHeader, 10);
      if (Number.isFinite(parsed) && parsed > 0) retryAfterSec = parsed;
    }

    try {
      const body = (await res.json()) as {
        error?: string;
        code?: string;
        retryAfterSec?: number;
        capacity?: CapacitySnapshot;
      };
      if (body.error) errText = body.error;
      if (body.code) code = body.code;
      if (typeof body.retryAfterSec === 'number') retryAfterSec = body.retryAfterSec;
      if (body.capacity) capacity = body.capacity;
    } catch {
      // ignore non-JSON error body
    }

    throw new ApiError(errText, {
      status: res.status,
      code,
      retryAfterSec,
      capacity
    });
  }

  return res.json() as Promise<T>;
}

export interface SessionResponse {
  hasDatabase: boolean;
  dbId: string | null;
  snapshot: DatabaseStateSnapshot | null;
  allowRecovery: boolean;
  capacity: CapacitySnapshot;
}

export async function fetchSession(): Promise<SessionResponse> {
  if (DEMO_MODE) return callDemo((engine) => engine.session());
  return apiFetch<SessionResponse>('/api/session');
}

export async function provisionDatabase(): Promise<{
  dbId: string;
  snapshot: DatabaseStateSnapshot;
  capacity: CapacitySnapshot;
}> {
  if (DEMO_MODE) return callDemo((engine) => engine.provision());
  return apiFetch('/api/databases?async=true', { method: 'POST' });
}

export async function recoverRegion(regionIndex: number): Promise<{
  dbId: string;
  recoveredKeys: number;
  snapshot: DatabaseStateSnapshot;
  capacity: CapacitySnapshot;
}> {
  return apiFetch('/api/databases/recover', {
    method: 'POST',
    body: JSON.stringify({ regionIndex })
  });
}

export async function executeCommand(
  dbId: string,
  command: string
): Promise<{
  ok: boolean;
  formatted: string;
  trace: CommandTrace;
  keys: KeyRecordSummary[];
}> {
  if (DEMO_MODE) return callDemo((engine) => engine.command(dbId, command));
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}/command`, {
    method: 'POST',
    body: JSON.stringify({ command })
  });
}

export async function inspectContainerPhysical(
  dbId: string,
  containerId: string
): Promise<ContainerSnapshot> {
  if (DEMO_MODE) return callDemo((engine) => engine.inspect(dbId, containerId));
  return apiFetch(
    `/api/databases/${encodeURIComponent(dbId)}/containers/${encodeURIComponent(containerId)}`
  );
}

export async function triggerReconstruct(dbId: string): Promise<{
  recoveredKeys: number;
  manifestFound: boolean;
  snapshot: DatabaseStateSnapshot;
}> {
  if (DEMO_MODE) return callDemo((engine) => engine.reconstruct(dbId));
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}/reconstruct`, {
    method: 'POST'
  });
}

export async function deleteDatabase(dbId: string): Promise<{
  deleted: boolean;
  capacity: CapacitySnapshot;
}> {
  if (DEMO_MODE) return callDemo((engine) => engine.destroy(dbId));
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}`, {
    method: 'DELETE'
  });
}

export async function downloadExport(dbId: string, format: 'json' | 'resp'): Promise<void> {
  if (DEMO_MODE) {
    const data = await callDemo((engine) => engine.export(dbId, format));
    saveFile(new Blob([data], { type: format === 'json' ? 'application/json' : 'text/plain' }), `${dbId}.${format}`);
    return;
  }
  const res = await fetch(
    `${ENGINE_HTTP_URL}/api/databases/${encodeURIComponent(dbId)}/export?format=${format}`,
    { credentials: 'include' }
  );
  if (!res.ok) {
    let msg = `Export failed (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new ApiError(msg, { status: res.status });
  }
  saveFile(await res.blob(), `${dbId}.${format}`);
}

function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
