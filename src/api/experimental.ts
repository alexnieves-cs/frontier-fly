/**
 * frontier-fly's experimental API: `import { ... } from 'frontier-fly/experimental'`.
 *
 * These are the engine pieces the CLI, the Python package and the pages are built from: real, tested and
 * used every day, but still being reshaped by the v2 work (imported buildings, the
 * pilot plug-in interface, standard outputs). Any minor release may change them; every change is listed in
 * the changelog and in api/frontier-fly.api.md. docs/API.md says how a name graduates to the stable API.
 */

// Fly FrontierBench headless: the env, one scored episode, and the built-in pilots.
export { createEnv } from '../sim/env';
export type { ExplorerEnv } from '../sim/env';
export { BenchEpisodeRecorder, benchEpisodeSetup, runBenchEpisode } from '../bench/run';
export type { BenchEpisode } from '../bench/run';
export { BENCH_TASKS, benchRuns } from '../bench/tasks';
export type { BenchRun, BenchTask } from '../bench/tasks';
export { trackRuns, trackTasks } from '../bench/hard';
export type { DriftProfile, SensorFaults } from '../bench/drift';
export type { DynamicParams } from '../bench/dynamic';
export { BASELINES, STAIR_BASELINES, plannerPilot, policyPilot, statelessPilot, viewPilot } from '../bench/baselines';

// Bring your own drone: drone files (drones/drone.schema.json, docs/DRONES.md), the built-in drones, and how a
// drone becomes a flight's settings. Fly one with runBenchEpisode(env, task, { ...run, drone }).
export {
  DEFAULT_DRONE,
  DRONES,
  DRONE_SCHEMA_VERSION,
  DroneFileError,
  applyDrone,
  applyDroneNoise,
  describeDrone,
  droneDynParams,
  droneEnergyModel,
  droneSchema,
  droneVehicle,
  parseDrone,
  validateDrone,
} from '../drone';
export type {
  DroneAirframe,
  DroneBattery,
  DroneConfig,
  DroneFaults,
  DroneIssue,
  DroneLimits,
  DroneNoise,
  DroneSensors,
  DroneTaskContext,
  DroneValidation,
  DroneWorld,
} from '../drone';
export type { VehicleConfig } from '../shared/types';

// The whole woods-to-building mission, headless.
export { createMissionRunner, runMission } from '../mission/autonomy/runner';
export { buildMissionWorld, missionForWorld } from '../mission/autonomy/world';
export { createPerceptionSource } from '../mission/autonomy/perception';
export type { PerceptionOptions } from '../mission/autonomy/perception';
export { policyFromCheckpoint } from '../mission/autonomy/policy';
export { buildReport, reportMarkdown } from '../mission/autonomy/report';
export { SCENARIOS, loadScenario } from '../mission/autonomy/scenarios';
export type { Scenario, ScenarioId } from '../mission/autonomy/scenarios';
export { BENCH_SCENARIOS, MISSION_MODES, MISSION_MODE_SPECS, missionModeOptions } from '../eval/missions';
export type { MissionMode, MissionModeSpec } from '../eval/missions';
export type {
  AutonomyReport,
  LiveDetectionSource,
  MissionForWorldOptions,
  MissionRunner,
  MissionWorld,
  MissionWorldOptions,
  RunRecord,
  RunnerOptions,
} from '../mission/autonomy/contracts';
export { routeFromCoverage } from '../mission/export';
export { woodsSampleMission } from '../mission/outdoorWorld';

// Buildings: generated from a seed, read from and written to JSON, or converted from real floor plans.
export { generateBuilding } from '../gen/building';
export { buildingFromJson, buildingToJson } from '../shared/serialize';
export type { BuildingSpec, GenParams } from '../shared/types';
export { parsePlanSet, planBuilding, planToBuilding } from '../plans';
export type { ConvertedPlan, PlanRecord, PlanSet } from '../plans';

// Your own building: read a floor plan from GeoJSON, ASCII DXF, a ROS occupancy map or plan JSON, check every
// room can be reached, and fly it under the apartments task's rules (docs/BUILDINGS.md).
export { BUILDING_FORMATS, ImportError, checkBuilding, detectFormat, importBuilding, planToGeoJson } from '../plans/import';
export type { BuildingCheck, BuildingFile, BuildingFormat, BuildingSummary, ImportOptions, ImportedBuilding } from '../plans/import';
export { buildingEpisodeSetup } from '../plans/import/episode';
export { buildingRuns, buildingTask } from '../bench/building';
export type { BuildingTaskOptions } from '../bench/building';

// Flight logs as MCAP for Foxglove (docs/FORMATS.md): a bench flight recorded step by step, a mission, the
// building as boxes, and the writer and reader behind them.
export { FLIGHT_LOG_CHANNELS, FLIGHT_LOG_VERSION, readFlightLog, writeFlightLog, yawPitchRollQuat } from '../formats/mcap';
export type { FlightLog, FlightLogBox, FlightLogEntry, FlightLogFrame, FlightLogMessage } from '../formats/mcap';
export { LIDAR_SCAN, buildingBoxes, missionFlightLog, recordBenchFlight } from '../formats/flightLogs';
export type { RecordedFlight } from '../formats/flightLogs';

// The wire formats under the autopilot link: ArduPilot's JSON SITL protocol (servo packets in, one JSON line
// of vehicle state out) and its lockstep session. The stable entry point is createAutopilotSim.
export { ArduPilotSimSession, SERVO_MAGIC_16, SERVO_MAGIC_32, decodeServoPacket, encodeJsonState, encodeServoPacket, pwmToOutput } from '../autopilot/ardupilot';
export type { ArduPilotSessionOptions, ArduPilotStats, JsonState, ServoPacket } from '../autopilot/ardupilot';
// The ROS 2 bridge (docs/ROS2.md), simulation only: one drone stepped on the sim clock and seen and steered
// through ROS 2 topics over rosbridge, plus the rosbridge client, message builders and camera behind it.
export { DEFAULT_FRAMES, ROS_TOPICS, RosSimBridge } from '../ros/bridge';
export type { BridgeSetup, BridgeStatus, RosBridgeOptions, RosFrames, RosLink } from '../ros/bridge';
export { BridgeCamera } from '../ros/camera';
export type { BridgeCameraFrame, BridgeCameraOptions } from '../ros/camera';
export { ROS_TYPES, base64, fromBase64, rosSeconds, rosTime, twistToAction } from '../ros/messages';
export type { PinholeIntrinsics, RosTime, RosTwist } from '../ros/messages';
export { RosbridgeClient } from '../ros/rosbridge';
export type { RosServiceHandler, RosSocket, RosbridgeStatus } from '../ros/rosbridge';

// The crash test (docs/CRASH_TEST.md): its conditions and flights, flying one of them with any pilot, drone and
// building, the diagnosis of a crash, the verdict, and the report every way of running it writes.
export {
  CAUSES, CONDITIONS, MISSES, REPORT_CSS, CRASH_TEST_SEED, DEPTHS, DISCLAIMER, LAB_REPORT_FORMAT, LAB_REPORT_VERSION, LabReportError, VERDICT_TITLES,
  buildLabReport, buildingSeconds, conditionById, crashTestId, flyLabFlight, judge, labReportSchema, labUnits, missingFlights, parseLabReport,
  reportDocument, reportHtml, reportMarkdown as crashTestMarkdown, verdictExitCode,
} from '../lab';
export type {
  CauseCount, CauseId, Condition, ConditionGroup, ConditionResult, Depth, Diagnosis, FlownFlight, HitKind, LabBuilding, LabFlight,
  LabReplay, LabReport, LabReportInput, LabScene, LabSetup, LabSubject, LabUnit, LabVerdict, Miss, MissId, RenderOptions, Trace, VerdictId,
} from '../lab';
