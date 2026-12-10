// Shared by the page's light entry (main.ts) and its 3D player (player.ts).

export const STAGE_W = 1920;
export const STAGE_H = 1080;
export const FPS = 30;
/** The films this build ships, under public/swarm/. */
export const FILMS = [
  { id: 'hard-83101-4', label: '4 drones · 20 m building' },
  { id: 'large-83601-4', label: '4 drones · 40 m building' },
  // The one PX4 team flight on the hard test set where two drones passed closer than 0.35 m.
  { id: 'hard-83102-4', label: 'The close pass · 20 m building' },
];

export interface SwarmApi {
  ready: boolean;
  error: string | null;
  frames: number;
  fps: number;
  /** Render frame i. Every frame is a pure function of its time, so any order works. */
  render(i: number): void;
  /** Film time, sim time and shot of frame i (for tooling). */
  info?(i: number): { tau: number; t: number; shot: string; cam: number[] };
}

declare global {
  interface Window {
    __swarm?: SwarmApi;
  }
}
