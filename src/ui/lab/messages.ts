/** What the page and its flying workers say to each other. */
import type { DroneConfig } from '../../drone';
import type { FlownFlight, LabUnit } from '../../lab';
import type { PlanRecord } from '../../plans/types';

export type PilotSource = { kind: 'built-in'; id: string } | { kind: 'file'; name: string; code: string };

export interface FlySetup {
  pilot: PilotSource;
  drone: DroneConfig;
  plan?: PlanRecord;
  /** Seconds a flight gets; left out, the worker works it out from the building. */
  seconds?: number;
  /** The blind test's key, when the report being flown again has one. */
  key?: string;
}

export type ToWorker = { type: 'setup'; setup: FlySetup } | { type: 'fly'; unit: LabUnit };

export type FromWorker =
  | { type: 'ready'; pilotName: string; seconds: number }
  | { type: 'flown'; unit: LabUnit; flown: Required<FlownFlight> }
  | { type: 'error'; message: string; unit?: LabUnit };
