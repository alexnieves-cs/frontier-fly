import type { CameraMode, QualityPreset, SensorMode } from '../shared/types';
import { readRendererChoice, type QualityChoice, type RendererChoice } from '../viz/quality';
import { readIntIn, readNumberIn, readSeed } from '../shared/urlParams';

export interface LaunchParams {
  seed: number;
  camera: CameraMode;
  tod: number;
  shot: 'day' | 'night' | 'fpv' | 'dusk' | 'targets' | 'targets-room' | 'targets-night' | null;
  train: boolean;
  stage: number | 'auto';
  flashlight: boolean;
  lights: boolean;
  /** The preset in use; the page updates it once `qualityChoice` 'auto' has resolved. */
  quality: QualityPreset;
  /** What the URL asked for. */
  qualityChoice: QualityChoice;
  /** WebGL2 unless the URL opts in with `?renderer=webgpu`. */
  renderer: RendererChoice;
  sensor: SensorMode;
  pilot: 'keys' | 'heuristic' | 'policy';
  /** `?plan=<id or index>` flies a real apartment (public/plans) instead of a generated building. */
  plan: string | null;
}

export function readLaunchParams(search = window.location.search): LaunchParams {
  const q = new URLSearchParams(search);
  const shotRaw = q.get('shot');
  const shot =
    shotRaw === 'day' ||
    shotRaw === 'night' ||
    shotRaw === 'fpv' ||
    shotRaw === 'dusk' ||
    shotRaw === 'targets' ||
    shotRaw === 'targets-room' ||
    shotRaw === 'targets-night'
      ? shotRaw
      : null;
  const cameraRaw = q.get('camera');
  let camera: CameraMode = cameraRaw === 'fpv' || cameraRaw === 'overview' || cameraRaw === 'chase' ? cameraRaw : 'chase';
  let tod = readNumberIn(q.get('tod'), 0, 24, 13);
  let flashlight = q.get('flash') === '1';
  let lights = q.get('lights') !== '0';
  if (shot === 'day') {
    tod = 13;
    camera = 'chase';
    flashlight = false;
    lights = true;
  } else if (shot === 'dusk') {
    tod = 18.5;
    camera = 'chase';
  } else if (shot === 'night') {
    tod = 22.5;
    camera = 'chase';
    flashlight = true;
    lights = false;
  } else if (shot === 'fpv') {
    tod = 22;
    camera = 'fpv';
    flashlight = true;
    lights = false;
  } else if (shot === 'targets' || shot === 'targets-room') {
    tod = 13;
    camera = 'fpv';
    flashlight = false;
    lights = true;
  } else if (shot === 'targets-night') {
    tod = 22.5;
    camera = 'fpv';
    flashlight = true;
    lights = false;
  }
  const stageRaw = q.get('stage');
  const stage = stageRaw == null || stageRaw === 'auto' ? 'auto' : readIntIn(stageRaw, 0, 5, 0);
  // No `?quality=`: the page picks (low on software or slow GL, else high). Stills (`?shot=`) keep the full look.
  const qualityRaw = q.get('quality');
  const qualityChoice: QualityChoice = qualityRaw === 'low' || qualityRaw === 'high' ? qualityRaw : shot ? 'high' : 'auto';
  const quality: QualityPreset = qualityChoice === 'low' ? 'low' : 'high';
  const sensorRaw = q.get('sensor');
  let sensor: SensorMode = sensorRaw === 'ir' || sensorRaw === 'depth' ? sensorRaw : 'rgb';
  if (shot === 'night' || shot === 'fpv') sensor = q.get('sensor') === 'ir' ? 'ir' : 'rgb';
  const pilotRaw = q.get('pilot');
  // A first visit flies the shipped policy so the drone is exploring when the page opens. Flight keys take over
  // whenever they are held, whatever the pilot.
  const pilot = pilotRaw === 'policy' || pilotRaw === 'keys' || pilotRaw === 'heuristic' ? pilotRaw : shot ? 'heuristic' : 'policy';
  return {
    seed: readSeed(q.get('seed'), 42),
    camera,
    tod,
    shot,
    train: q.get('train') === '1',
    stage,
    flashlight,
    lights,
    quality,
    qualityChoice,
    renderer: readRendererChoice(search),
    sensor,
    pilot,
    plan: (q.get('plan') ?? '').trim().slice(0, 64) || null,
  };
}

export function writeLaunchParams(params: LaunchParams): void {
  const q = new URLSearchParams();
  q.set('seed', String(params.seed));
  q.set('camera', params.camera);
  q.set('tod', params.tod.toFixed(2));
  if (params.stage !== 'auto') q.set('stage', String(params.stage));
  if (params.train) q.set('train', '1');
  if (params.shot) q.set('shot', params.shot);
  if (params.renderer === 'webgpu') q.set('renderer', 'webgpu');
  if (params.plan) q.set('plan', params.plan);
  const url = `${window.location.pathname}?${q.toString()}`;
  window.history.replaceState(null, '', url);
}
