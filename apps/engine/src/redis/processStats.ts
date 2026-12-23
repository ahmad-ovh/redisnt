/** What the process reports about itself. In a browser there is no such process, and all is zero. */
const host = (globalThis as { process?: Partial<NodeJS.Process> }).process;

export const memoryUsage = (): { heapUsed: number; rss: number } => host?.memoryUsage?.() ?? { heapUsed: 0, rss: 0 };
export const cpuUsage = (): { system: number; user: number } => host?.cpuUsage?.() ?? { system: 0, user: 0 };
export const platform = `${host?.platform ?? 'browser'} ${host?.arch ?? ''}`.trim();
export const processId = host?.pid ?? 0;
