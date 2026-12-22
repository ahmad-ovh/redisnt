import type {
  CommandTrace,
  ContainerSnapshot,
  DatabaseStateSnapshot,
  KeyRecordSummary
} from '@redisnt/shared';

export const ENGINE_HTTP_URL =
  process.env.NEXT_PUBLIC_ENGINE_HTTP_URL || 'http://127.0.0.1:4000';

export const ENGINE_WS_URL =
  process.env.NEXT_PUBLIC_ENGINE_WS_URL || 'ws://127.0.0.1:4000/ws';

const LOCAL_SID_KEY = 'redisnt_local_session_id';

function getStoredSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(LOCAL_SID_KEY);
}

function storeSessionId(sid: string): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(LOCAL_SID_KEY, sid);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  const sid = getStoredSessionId();
  if (sid) {
    headers.set('x-redisnt-session', sid);
  }

  const res = await fetch(`${ENGINE_HTTP_URL}${path}`, {
    ...init,
    headers,
    credentials: 'include'
  });

  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) errText = body.error;
    } catch {
      // ignore
    }
    throw new Error(errText);
  }

  return res.json() as Promise<T>;
}

export async function fetchSession(): Promise<{
  sessionId: string;
  hasDatabase: boolean;
  dbId: string | null;
  snapshot: DatabaseStateSnapshot | null;
}> {
  const data = await apiFetch<{
    sessionId: string;
    hasDatabase: boolean;
    dbId: string | null;
    snapshot: DatabaseStateSnapshot | null;
  }>('/api/session');
  if (data.sessionId) storeSessionId(data.sessionId);
  return data;
}

export async function provisionDatabase(): Promise<{
  dbId: string;
  snapshot: DatabaseStateSnapshot;
}> {
  return apiFetch('/api/databases?async=true', { method: 'POST' });
}

export async function recoverRegion(regionIndex: number): Promise<{
  dbId: string;
  recoveredKeys: number;
  snapshot: DatabaseStateSnapshot;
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

export async function deleteDatabase(dbId: string): Promise<{ deleted: boolean }> {
  return apiFetch(`/api/databases/${encodeURIComponent(dbId)}`, {
    method: 'DELETE'
  });
}

export function getExportUrl(dbId: string, format: 'json' | 'resp'): string {
  return `${ENGINE_HTTP_URL}/api/databases/${encodeURIComponent(dbId)}/export?format=${format}`;
}
