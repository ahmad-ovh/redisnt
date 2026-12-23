import type {
  CapacitySnapshot,
  CommandTrace,
  ContainerSnapshot,
  DatabaseStateSnapshot,
  KeyRecordSummary
} from '@redisnt/shared';

export const ENGINE_HTTP_URL =
  process.env.NEXT_PUBLIC_ENGINE_HTTP_URL || 'http://localhost:4000';

export const ENGINE_WS_URL =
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
  return apiFetch<SessionResponse>('/api/session');
}

export async function provisionDatabase(): Promise<{
  dbId: string;
  snapshot: DatabaseStateSnapshot;
  capacity: CapacitySnapshot;
}> {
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
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}/command`, {
    method: 'POST',
    body: JSON.stringify({ command })
  });
}

export async function inspectContainerPhysical(
  dbId: string,
  containerId: string
): Promise<ContainerSnapshot> {
  return apiFetch(
    `/api/databases/${encodeURIComponent(dbId)}/containers/${encodeURIComponent(containerId)}`
  );
}

export async function triggerReconstruct(dbId: string): Promise<{
  recoveredKeys: number;
  manifestFound: boolean;
  snapshot: DatabaseStateSnapshot;
}> {
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}/reconstruct`, {
    method: 'POST'
  });
}

export async function deleteDatabase(dbId: string): Promise<{
  deleted: boolean;
  capacity: CapacitySnapshot;
}> {
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}`, {
    method: 'DELETE'
  });
}

export async function downloadExport(dbId: string, format: 'json' | 'resp'): Promise<void> {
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
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${dbId}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
