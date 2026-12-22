/**
 * The crash-test lab's engine, free of the page and of Node: the test's conditions, flying one of its flights,
 * and the report. docs/CRASH_TEST.md is the guide.
 *
 *   const units = labUnits(DEPTHS.standard);                                   // every flight of the test
 *   const flown = units.map((u) => flyLabFlight(env, conditionById(u.condition)!, u.seed, pilot, setup));
 *   const report = buildLabReport({ frontierFly, subject, drone, seconds, count, flown });
 */
export { CONDITIONS, CRASH_TEST, CRASH_TEST_SEED, CRASH_TEST_VERSION, DEPTHS, conditionById, conditionDrone, conditionRun, conditionTask, crashTestId, flightSeconds } from './conditions';
export type { Condition, ConditionGroup, Depth } from './conditions';
export { buildingSeconds, labUnits, unitKey } from './plan';
export type { LabUnit } from './plan';
export { flyLabFlight } from './flight';
export type { LabFlight, LabSetup, Trace } from './flight';
export { CAUSES, MISSES, diagnoseCrash } from './diagnose';
export type { CauseId, Diagnosis, HitKind, Miss, MissId } from './diagnose';
export { DISCLAIMER, VERDICT_TITLES, causeOf, crashInterval, judge, verdictExitCode } from './verdict';
export type { CauseCount, ConditionResult, LabVerdict, VerdictId } from './verdict';
export { LAB_REPORT_FORMAT, LAB_REPORT_VERSION, LabReportError, buildLabReport, labReportSchema, missingFlights, parseLabReport, pickReplays, readLabReport } from './report';
export type { FlownFlight, LabBuilding, LabReplay, LabReport, LabReportInput, LabSubject } from './report';
export type { LabScene } from './scene';
export { REPORT_CSS, reportDocument, reportHtml, reportText } from './render';
export type { RenderOptions } from './render';
export { DIALS, asLabUnits, breakingPoint, dialById, flyLabUnit, landUnit, measuredLevels, nextFlights } from './breaking';
export type { BreakingOptions, BreakingPoint, Dial } from './breaking';
export { reportMarkdown } from './markdown';
export { reportFromHash, reportToHash } from './share';
