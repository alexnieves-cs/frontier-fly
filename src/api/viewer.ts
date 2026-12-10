/**
 * frontier-fly's flight viewer: `import { ... } from 'frontier-fly/viewer'`. Experimental, like
 * `frontier-fly/experimental`: any minor release may change it, and the changelog says what changed.
 *
 * Record a FrontierBench flight's path, then draw it top-down over the floor plan as an SVG string or onto a 2D
 * canvas. It has no dependencies and no DOM types, so it runs in Node, a browser page or a worker.
 */
export { DEFAULT_COLORS, drawFlight, drawingSize, flightSvg, recordFlight } from '../viewer/flight';
export type { Canvas2D, DrawOptions, FlightRecording, RecordOptions, ViewerColors } from '../viewer/flight';
