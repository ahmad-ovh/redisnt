'use client';

type SoundKey =
  | 'chest_open'
  | 'chest_close'
  | 'barrel_open'
  | 'barrel_close'
  | 'step_stone'
  | 'block_place'
  | 'item_pop'
  | 'ui_click';

const SOUND_PATHS: Record<SoundKey, string[]> = {
  chest_open: ['/mc-assets/sounds/chest_open.ogg'],
  chest_close: ['/mc-assets/sounds/chest_close.ogg'],
  barrel_open: ['/mc-assets/sounds/barrel_open1.ogg', '/mc-assets/sounds/barrel_open2.ogg'],
  barrel_close: ['/mc-assets/sounds/barrel_close.ogg'],
  step_stone: [
    '/mc-assets/sounds/step_stone1.ogg',
    '/mc-assets/sounds/step_stone2.ogg',
    '/mc-assets/sounds/step_stone3.ogg',
    '/mc-assets/sounds/step_stone4.ogg'
  ],
  block_place: ['/mc-assets/sounds/block_place1.ogg', '/mc-assets/sounds/block_place2.ogg'],
  item_pop: ['/mc-assets/sounds/item_pop.ogg'],
  ui_click: ['/mc-assets/sounds/ui_click.ogg']
};

class MinecraftAudioEngine {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer | null>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private availableSounds: Set<string> | null = null;
  private manifestPromise: Promise<Set<string>> | null = null;
  private enabled = true;
  private lastPlayed = new Map<SoundKey, number>();

  setEnabled(value: boolean): void {
    this.enabled = value;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private async getAvailable(): Promise<Set<string>> {
    if (this.availableSounds) return this.availableSounds;
    if (!this.manifestPromise) {
      this.manifestPromise = fetch('/mc-assets/manifest.json')
        .then(async (res) => {
          if (!res.ok) return new Set<string>();
          const data = (await res.json()) as { sounds?: string[] };
          const set = new Set((data.sounds ?? []).map((s) => `/mc-assets/${s}`));
          this.availableSounds = set;
          return set;
        })
        .catch(() => {
          this.availableSounds = new Set();
          return this.availableSounds;
        });
    }
    return this.manifestPromise;
  }

  private async loadBuffer(url: string): Promise<AudioBuffer | null> {
    if (this.buffers.has(url)) return this.buffers.get(url) ?? null;
    const existing = this.loading.get(url);
    if (existing) return existing;

    const p = (async () => {
      const available = await this.getAvailable();
      if (!available.has(url)) {
        this.buffers.set(url, null);
        return null;
      }
      const ctx = this.getContext();
      if (!ctx) return null;
      try {
        const res = await fetch(url);
        if (!res.ok) {
          this.buffers.set(url, null);
          return null;
        }
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.buffers.set(url, decoded);
        return decoded;
      } catch {
        this.buffers.set(url, null);
        return null;
      }
    })();

    this.loading.set(url, p);
    return p;
  }

  async play(
    key: SoundKey,
    opts?: { volume?: number; pitchMin?: number; pitchMax?: number; minIntervalMs?: number }
  ): Promise<void> {
    if (!this.enabled || typeof window === 'undefined') return;
    const now = performance.now();
    const minInterval = opts?.minIntervalMs ?? 55;
    const prev = this.lastPlayed.get(key) ?? 0;
    if (now - prev < minInterval) return;
    this.lastPlayed.set(key, now);

    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') return;

    const candidates = SOUND_PATHS[key];
    const url = candidates[Math.floor(Math.random() * candidates.length)];
    const buffer = await this.loadBuffer(url);
    if (!buffer) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const pMin = opts?.pitchMin ?? 0.94;
    const pMax = opts?.pitchMax ?? 1.06;
    src.playbackRate.value = pMin + Math.random() * (pMax - pMin);

    const gain = ctx.createGain();
    gain.gain.value = opts?.volume ?? 0.32;

    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  }

  unlock(): void {
    this.getContext();
  }
}

export const mcAudio = new MinecraftAudioEngine();
