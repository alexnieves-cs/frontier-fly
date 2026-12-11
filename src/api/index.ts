/**
 * frontier-fly's stable API: `import { ... } from 'frontier-fly'`.
 *
 * Everything exported here is covered by the contract in docs/API.md: within a major version it keeps
 * working, a breaking change waits for the next major, and a removal is deprecated first. The exact
 * surface is recorded in api/frontier-fly.api.md (`npm run api:report`), and CI fails when it changes
 * without the change being announced. Things that may still move are in `frontier-fly/experimental`
 * (./experimental.ts); anything not exported from either is internal and can change in any release.
 *
 * Every type a stable export mentions is exported here too, so a caller can name it.
 */

// The FrontierBench pilot contract: what a submitted pilot sees and returns.
export type { BenchContext, BenchPilot, BenchPilotFactory } from '../bench/pilot';
export type { SensorFrame } from '../sim/sensorPlanner';
export type { PersonSighting } from '../bench/overwatch';
export type { PoseHealth, TrackState } from '../loc/types';

// The frozen tracks, versions and seeds a score is reported on. The task tables themselves (BenchTask) are
// still gaining parameters and are in frontier-fly/experimental.
export { BENCH_SEEDS, BENCH_VERSION, benchSeeds, SAFE_COLLISIONS } from '../bench/tasks';
export type { BenchSplit } from '../bench/tasks';
export { HARD_TRACKS, HARD_VERSION } from '../bench/hard';
export type { HardTrack } from '../bench/hard';
export { CAMERA_FOV, HOME_RADIUS } from '../bench/run';
export { LIGHTING_PRESETS } from '../sim/lighting';
export type { LightingPreset } from '../sim/lighting';

// The observation and action a policy reads and writes (src/sim/OBS_LAYOUT.md).
export { ACT_DIM, FLOOR_HEIGHT, LIDAR_H, LIDAR_MAX, LIDAR_TILT, MAP_SIZE, OBS, OBS_DIM, OBS_VERSION, POLICY_DT, VOXEL } from '../shared/constants';

// The mission file (src/mission/mission.schema.json), its validator and the share-link encoding.
export {
  ENTRY_POLICIES,
  MISSION_SCHEMA_VERSION,
  MISSION_TYPES,
  TARGET_KINDS,
  blankMission,
  canonicalMission,
  canonicalMissionJson,
  decodeMissionHash,
  missionToHash,
  sampleMission,
  validateMission,
} from '../mission';
export type {
  EntryPolicy,
  Mission,
  MissionIssue,
  MissionType,
  MissionValidation,
  NoFlyZone,
  Point,
  StartPose,
  TargetKind,
  TargetSpec,
} from '../mission';
export type { AltitudeBand, MissionBudgets, Ring } from '../mission/types';

// Flight plans for real ground stations: QGroundControl .plan, Mission Planner .waypoints, MAVLink items.
export {
  GEO_ORIGINS,
  buildFlightPlan,
  importQgcPlan,
  mavlinkJson,
  qgcPlanJson,
  routeFromPreview,
  routeFromWaypoints,
  routeLength,
  toMavlink,
  toQgcPlan,
  toWpl,
} from '../mission/export';
export type {
  AltitudeRef,
  ExportOptions,
  Finish,
  Firmware,
  FlightItem,
  FlightPlan,
  FlightSummary,
  GeoOrigin,
  GeoOriginId,
  GeoPoint,
  LegKind,
  MavlinkExport,
  MavlinkMissionItemInt,
  MissionRoute,
  PlanImport,
  QgcPlan,
  RouteLeg,
  RoutePoint,
} from '../mission/export';
export type { FencePolygon } from '../mission/export/flightPlan';
export type { QgcSimpleItem } from '../mission/export/formats';
export { MAV_FRAME } from '../mission/export/mavlink';
export type { MavFrame } from '../mission/export/mavlink';
export type { RouteSource, SimplifyOptions, WaypointRouteOptions } from '../mission/export/route';
export type { V3 } from '../mission/autonomy/contracts';

// Standard outputs (docs/FORMATS.md): result flights as CSV and JSON Lines (src/formats/flight.schema.json),
// and as a JUnit XML test report for CI systems (src/formats/junit.xsd).
export {
  FLIGHT_COLUMNS,
  FLIGHT_FORMAT_VERSION,
  flightColumns,
  flightRecords,
  flightsToCsv,
  flightsToJsonl,
  parseFlightsCsv,
  parseFlightsJsonl,
  recordEpisodes,
  resultTrack,
} from '../formats/flights';
export type { FlightRecord, FlightSource, FlightTrack } from '../formats/flights';
export { flightFailures, flightScore, flightsToJunit, parseJunit, resultToJunit } from '../formats/junit';
export type { FlightFailure, JunitCase, JunitOptions, JunitReport, JunitSuite } from '../formats/junit';

// Policy checkpoints (public/checkpoints/*.bin).
export { checkpointMismatch, parseCheckpoint } from '../rl/checkpoint';
export type { Checkpoint } from '../rl/checkpoint';

// The autopilot link (docs/AUTOPILOTS.md): frontier-fly as the simulator for PX4 or ArduPilot running in
// software (SITL). Transport-free; `frontier-fly autopilot` puts it on the socket each autopilot expects.
export { AUTOPILOT_PORTS, AUTOPILOT_STEP_US, AUTOPILOT_TRANSPORTS, AUTOPILOTS, createAutopilotSim } from '../autopilot';
export type { Autopilot, AutopilotSim, AutopilotSimOptions, AutopilotSimStats, AutopilotVehicleState } from '../autopilot';
