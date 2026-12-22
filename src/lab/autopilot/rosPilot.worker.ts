/**
 * The socket side of a ROS 2 pilot (rosProtocol.ts): a worker thread that holds the rosbridge
 * connection, publishes each step's messages and brings back the node's latest /cmd_vel.
 */
import { workerData, type MessagePort } from 'node:worker_threads';
import { RosbridgeClient } from '../../ros/rosbridge';
import { LAB_TOPICS, LAB_TOPIC_TYPES, labTopics, RANS, RCTL, RPHASE, type RosPilotSettings, type RosStep } from './rosProtocol';

const { ctl: ctlBuf, answer: ansBuf, port, url, settings } = workerData as { ctl: SharedArrayBuffer; answer: SharedArrayBuffer; port: MessagePort; url: string; settings: RosPilotSettings };
const ctl = new Int32Array(ctlBuf);
const answer = new Float64Array(ansBuf);
const POLICY_DT = 0.05;
/** Lockstep gives up on one answer after this long, wall ms: a node that has stopped must not stop the test. */
const LOCKSTEP_LIMIT_MS = 5000;

function setPhase(p: number, why?: string): void {
  if (why) port.postMessage({ type: 'error', text: why });
  Atomics.store(ctl, RCTL.PHASE, p);
  Atomics.notify(ctl, RCTL.PHASE);
  Atomics.notify(ctl, RCTL.ACK);
}

let wake: (() => void) | null = null;
/** Resolve on the next /cmd_vel or after `ms`. */
const nextCommand = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };
  });

async function main(): Promise<void> {
  let client: RosbridgeClient | null = null;
  const deadline = performance.now() + settings.startTimeoutS * 1000;
  while (!client) {
    try {
      client = await RosbridgeClient.connect(url, { timeoutMs: 5000 });
    } catch (e) {
      if (performance.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const ros = client;
  const topics = labTopics(settings.namespace);
  for (const k of Object.keys(LAB_TOPICS) as (keyof typeof LAB_TOPICS)[]) {
    if (k === 'cmdVel' || (k === 'map' && settings.map === 'none')) continue;
    ros.advertise(topics[k], LAB_TOPIC_TYPES[k], k === 'flight' || k === 'tfStatic' || k === 'map' ? { latch: true } : {});
  }
  let commands = 0;
  /** ROS time of the newest command, and whether one has come since this flight started. */
  let at = -Infinity;
  let now = 0;
  let fresh = false;
  ros.subscribe(topics.cmdVel, LAB_TOPIC_TYPES.cmdVel, (msg) => {
    const m = msg as { linear?: Record<string, unknown>; angular?: Record<string, unknown> };
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    answer[RANS.VX] = num(m.linear?.x);
    answer[RANS.VY] = num(m.linear?.y);
    answer[RANS.VZ] = num(m.linear?.z);
    answer[RANS.YAW] = num(m.angular?.z);
    commands++;
    at = now;
    fresh = true;
    wake?.();
  });
  ros.onclose = () => {
    setPhase(RPHASE.CLOSED, 'the connection to rosbridge closed');
    wake?.();
  };
  let due = 0;
  let queue = Promise.resolve();
  port.on('message', (step: RosStep) => {
    queue = queue.then(() => handle(step)).catch((e: unknown) => setPhase(RPHASE.FAILED, e instanceof Error ? e.message : String(e)));
  });
  setPhase(RPHASE.READY);

  async function handle(step: RosStep): Promise<void> {
    now = step.t;
    fresh = false;
    if (step.kind === 'start') at = -Infinity;
    for (const p of step.publish) ros.publish(p.topic, p.msg);
    if (step.kind === 'start') {
      // The flight's clock starts when the node first steers, so a node that is still loading loses no flight time.
      const until = performance.now() + settings.startTimeoutS * 1000;
      let beat = 0;
      while (!fresh && ros.isOpen && performance.now() < until) {
        await nextCommand(200);
        // A node that came up late still needs a scan to answer.
        if (!fresh && ++beat % 5 === 0) for (const p of step.publish) ros.publish(p.topic, p.msg);
      }
      if (!fresh) throw new Error(`no ${topics.cmdVel} within ${settings.startTimeoutS} s of the flight starting: is the node running, and does it publish geometry_msgs/msg/Twist there?`);
      due = performance.now();
    } else if (step.kind === 'step') {
      if (settings.lockstep) {
        const until = performance.now() + LOCKSTEP_LIMIT_MS;
        while (!fresh && ros.isOpen && performance.now() < until) await nextCommand(until - performance.now());
      }
      if (settings.rate > 0) {
        // Keep to the wall clock, but do not race to catch up after a stall.
        const period = (POLICY_DT / settings.rate) * 1000;
        due = Math.max(due + period, performance.now() - period);
        const wait = due - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      } else if (!settings.lockstep) await new Promise((r) => setImmediate(r));
    }
    const age = now - at;
    const stale = age > settings.commandTimeoutS + 1e-9;
    if (stale) answer.fill(0, 0, 4);
    answer[RANS.AGE] = Number.isFinite(age) ? age : -1;
    answer[RANS.SILENT] = stale ? 1 : 0;
    answer[RANS.COMMANDS] = commands;
    Atomics.add(ctl, RCTL.ACK, 1);
    Atomics.notify(ctl, RCTL.ACK);
  }
}

main().catch((e: unknown) => setPhase(RPHASE.FAILED, e instanceof Error ? e.message : String(e)));
