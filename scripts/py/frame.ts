// The sensor frame as a bench pilot gets it (frontierfly.pilot.SensorFrame), as one wire message: a JSON head,
// then the lidar in float64 and the voxel grids. python/frontierfly/env.py `_decode_frame` reads it.
import type { SensorFrame } from '../../src/sim/sensorPlanner';

export function exactFrame(f: SensorFrame): [Record<string, unknown>, Uint8Array] {
  const lidar64 = Float64Array.from(f.lidar);
  const grids = [f.seen, f.visited, ...(f.occupied ? [f.occupied] : [])];
  const out = new Uint8Array(lidar64.byteLength + grids.reduce((a, g) => a + g.byteLength, 0));
  out.set(new Uint8Array(lidar64.buffer), 0);
  let at = lidar64.byteLength;
  for (const g of grids) {
    out.set(g, at);
    at += g.byteLength;
  }
  const head = {
    vw: f.vw,
    vd: f.vd,
    floors: f.floors,
    floorHeight: f.floorHeight,
    pos: Array.from(f.pos),
    yaw: f.yaw,
    alt: f.alt,
    lidarRays: lidar64.length,
    occupied: f.occupied !== undefined,
    ...(f.vel ? { vel: Array.from(f.vel) } : {}),
    ...(f.person !== undefined ? { person: f.person } : {}),
    // JSON has no Infinity: the sigmas go as strings when they are not finite.
    ...(f.health ? { health: { ok: f.health.ok, state: f.health.state, sigmaM: String(f.health.sigmaM), sigmaMapM: String(f.health.sigmaMapM), sigmaYawRad: String(f.health.sigmaYawRad) } } : {}),
  };
  return [head, out];
}
