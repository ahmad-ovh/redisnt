'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyRecordSummary } from '@redisnt/shared';
import type { CameraMode } from '@/components/Warehouse3DView';
import { executeCommand, triggerReconstruct } from './api';
import type { Showcase, ShowcaseResults } from './showcases';

const DEFAULT_HOLD_MS = 1200;

export interface ShowcaseProgress {
  title: string;
  caption: string;
  step: number;
  total: number;
}

interface ShowcaseStage {
  setCamera(mode: CameraMode): void;
  /** Opens the inventory dialog on a slot, or closes it with `null`. */
  showContainer(target: { containerId: string; slot?: number } | null): void;
  onError(err: unknown): void;
}

/**
 * Plays a showcase with real commands: every walk, lid and item on screen comes from the
 * engine's live event stream. This hook only issues commands, narrates and moves the camera.
 */
export function useShowcase(stage: ShowcaseStage) {
  const [progress, setProgress] = useState<ShowcaseProgress | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;

  const stop = useCallback(() => cancelRef.current?.(), []);
  useEffect(() => stop, [stop]);

  const play = useCallback(async (dbId: string, showcase: Showcase, initialKeys: KeyRecordSummary[]) => {
    cancelRef.current?.();
    let cancelled = false;
    let onCancel!: () => void;
    const cancelSignal = new Promise<void>((resolve) => (onCancel = resolve));
    const cancel = () => {
      cancelled = true;
      onCancel();
    };
    cancelRef.current = cancel;

    const results: ShowcaseResults = { replies: [], totalMs: 0, keys: initialKeys };
    const { steps, title } = showcase;
    try {
      for (let i = 0; i < steps.length && !cancelled; i++) {
        const step = steps[i];
        const caption = typeof step.say === 'function' ? step.say(results) : step.say;
        setProgress({ title, caption, step: i + 1, total: steps.length });
        if (step.camera) stageRef.current.setCamera(step.camera);

        if (step.open) {
          const record = results.keys.find((k) => k.key === step.open?.key);
          const inBook = step.open.follow && record?.overflowContainerId;
          if (record) {
            stageRef.current.showContainer(
              inBook
                ? { containerId: record.overflowContainerId! }
                : { containerId: record.containerId, slot: record.slots[0] }
            );
          }
        }

        const work = async () => {
          if (step.run) {
            const started = Date.now();
            const outcomes = await Promise.all(step.run.map((command) => executeCommand(dbId, command)));
            const failed = outcomes.find((o) => !o.ok);
            if (failed) throw new Error(failed.formatted);
            results.replies = outcomes.map((o) => o.formatted);
            results.totalMs = Date.now() - started;
            // Commands sent together finish in any order; the longest key list is the newest.
            results.keys = outcomes.map((o) => o.keys).reduce((a, b) => (b.length >= a.length ? b : a));
          }
          if (step.reconstruct) {
            const started = Date.now();
            const { snapshot } = await triggerReconstruct(dbId);
            results.totalMs = Date.now() - started;
            results.keys = snapshot.keys;
          }
        };
        await Promise.race([work(), cancelSignal]);
        await Promise.race([
          new Promise((resolve) => setTimeout(resolve, step.holdMs ?? DEFAULT_HOLD_MS)),
          cancelSignal
        ]);
        if (step.open && !cancelled) stageRef.current.showContainer(null);
      }
    } catch (err) {
      if (!cancelled) stageRef.current.onError(err);
    } finally {
      // A newer showcase may already own the stage.
      if (cancelRef.current === cancel) {
        cancelRef.current = null;
        stageRef.current.showContainer(null);
        stageRef.current.setCamera('point_x');
        setProgress(null);
      }
    }
  }, []);

  return { progress, play, stop };
}
