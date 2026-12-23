/** Display names of a room's bots, in the same order as their skins and colours. */
export const CREW = [
  { name: 'Steve', skin: 'player_steve', color: '#ef4444' },
  { name: 'Kai', skin: 'player_kai', color: '#10b981' },
  { name: 'Ari', skin: 'player_ari', color: '#f59e0b' },
  { name: 'Makena', skin: 'player_makena', color: '#a855f7' }
] as const;

export function crewMember(index: number) {
  return CREW[index % CREW.length];
}

/** Replaces the bots' server usernames (`redisnt_76`) with their display names. */
export function withCrewNames(text: string, workers: Array<{ username: string }>): string {
  const names = new Map(workers.map((worker, index) => [worker.username, crewMember(index).name]));
  return text.replace(/[A-Za-z0-9_]+/g, (word) => names.get(word) ?? word);
}
