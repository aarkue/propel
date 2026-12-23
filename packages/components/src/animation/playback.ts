/** Playback state of an animation view. */
export interface PlaybackControls {
  /** Seconds the whole log plays in (the speed menu offers 20, 60, 300, 1200). Default 60. */
  speed: number;
  /** The playhead in epoch ms; null for the start. Transient: controllable, but never kept in the
   *  view state. Reported through `onControlsChange` after a seek, a pause and the end of playback,
   *  not on every frame. Default null. */
  time: number | null;
}

export const DEFAULT_PLAYBACK_CONTROLS: PlaybackControls = { speed: 60, time: null };

export const PLAYBACK_TRANSIENT: readonly ("time" | "speed")[] = ["time"];

/** The playback fields as `TokenAnimator` props. `speedReadOnly`: the host fixes the speed (see
 *  `isFixedControl`). */
export function playbackProps(
  c: PlaybackControls,
  set: (patch: Partial<PlaybackControls>) => void,
  speedReadOnly = false,
) {
  return {
    time: c.time,
    onTimeChange: (time: number) => set({ time }),
    speed: c.speed,
    onSpeedChange: (speed: number) => set({ speed }),
    speedReadOnly,
  };
}
