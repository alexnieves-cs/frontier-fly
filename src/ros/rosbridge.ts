// A small client for the rosbridge v2 protocol (rosbridge_suite's ROSBRIDGE_PROTOCOL.md), JSON over a
// WebSocket. It covers what the bridge needs: advertise and publish topics, subscribe to topics, and offer
// services that ROS nodes call. rosbridge_server runs inside ROS 2 and turns these into real ROS 2 topics,
// so frontier-fly needs no ROS install of its own: only a WebSocket.

/** What the client needs of a WebSocket: the browser's and Node 22's global WebSocket both fit. */
export interface RosSocket {
  readonly readyState: number;
  /** Bytes queued but not yet sent (the bridge skips camera frames while this is large). */
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

/** A service handler: the request's fields in, the response's fields out (or a promise of them). */
export type RosServiceHandler = (args: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;

export interface RosbridgeStatus {
  level: string;
  msg: string;
}

const OPEN = 1;

/**
 * One connection to a rosbridge server. Construct it with an open (or opening) socket, or call
 * `RosbridgeClient.connect(url)`. Advertisements are sent once; publishing on an unadvertised topic throws.
 */
export class RosbridgeClient {
  private readonly advertised = new Map<string, string>();
  private readonly subscriptions = new Map<string, Set<(msg: unknown) => void>>();
  private readonly services = new Map<string, RosServiceHandler>();
  private closed = false;
  /** Server status messages (warnings and errors about bad messages), newest last; at most 50 kept. */
  readonly status: RosbridgeStatus[] = [];
  /** Called when the socket closes, for any reason. */
  onclose: (() => void) | null = null;

  constructor(private readonly socket: RosSocket) {
    socket.onmessage = (ev) => this.receive(ev.data);
    socket.onclose = () => {
      this.closed = true;
      this.onclose?.();
    };
  }

  /** Open a WebSocket to `url` (ws://host:9090 for rosbridge_websocket's default) and wait for it. */
  static connect(url: string, options: { timeoutMs?: number; WebSocket?: new (url: string) => RosSocket } = {}): Promise<RosbridgeClient> {
    const Ctor = options.WebSocket ?? (globalThis as { WebSocket?: new (url: string) => RosSocket }).WebSocket;
    if (!Ctor) return Promise.reject(new Error('no WebSocket in this runtime (Node 22 or a browser has one)'));
    return new Promise((resolve, reject) => {
      let socket: RosSocket;
      try {
        socket = new Ctor(url);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      const timer = setTimeout(() => {
        socket.onclose = null;
        socket.onerror = null;
        socket.close();
        reject(new Error(`no answer from ${url} within ${options.timeoutMs ?? 10000} ms`));
      }, options.timeoutMs ?? 10000);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve(new RosbridgeClient(socket));
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`could not connect to ${url}`));
      };
      socket.onclose = () => {
        clearTimeout(timer);
        reject(new Error(`${url} closed the connection`));
      };
    });
  }

  get isOpen(): boolean {
    return !this.closed && this.socket.readyState === OPEN;
  }

  /** Bytes the socket has queued, 0 when it cannot tell. */
  get backlog(): number {
    return this.socket.bufferedAmount ?? 0;
  }

  private send(op: Record<string, unknown>): void {
    if (!this.isOpen) return;
    this.socket.send(JSON.stringify(op));
  }

  /** Announce a topic this client publishes. `latch` keeps the last message for late subscribers (transient local). */
  advertise(topic: string, type: string, options: { latch?: boolean; queueSize?: number } = {}): void {
    const known = this.advertised.get(topic);
    if (known === type) return;
    if (known) throw new Error(`${topic} is already advertised as ${known}`);
    this.advertised.set(topic, type);
    this.send({ op: 'advertise', id: `advertise:${topic}`, topic, type, ...(options.latch ? { latch: true } : {}), ...(options.queueSize ? { queue_size: options.queueSize } : {}) });
  }

  publish(topic: string, msg: unknown): void {
    if (!this.advertised.has(topic)) throw new Error(`publish on ${topic} before advertise`);
    this.send({ op: 'publish', topic, msg });
  }

  /** Receive a topic. `throttleMs` asks the server to send at most one message per that many ms. */
  subscribe(topic: string, type: string, callback: (msg: unknown) => void, options: { throttleMs?: number; queueLength?: number } = {}): () => void {
    let set = this.subscriptions.get(topic);
    if (!set) {
      set = new Set();
      this.subscriptions.set(topic, set);
      this.send({ op: 'subscribe', id: `subscribe:${topic}`, topic, type, throttle_rate: options.throttleMs ?? 0, queue_length: options.queueLength ?? 1 });
    }
    set.add(callback);
    return () => {
      const s = this.subscriptions.get(topic);
      if (!s) return;
      s.delete(callback);
      if (s.size === 0) {
        this.subscriptions.delete(topic);
        this.send({ op: 'unsubscribe', id: `subscribe:${topic}`, topic });
      }
    };
  }

  /** Offer a ROS service (`ros2 service call <service> <type>` reaches `handler`). */
  advertiseService(service: string, type: string, handler: RosServiceHandler): void {
    this.services.set(service, handler);
    this.send({ op: 'advertise_service', service, type });
  }

  /** Withdraw everything this client offered and close the socket. */
  close(): void {
    if (this.closed) return;
    for (const topic of this.advertised.keys()) this.send({ op: 'unadvertise', id: `advertise:${topic}`, topic });
    for (const service of this.services.keys()) this.send({ op: 'unadvertise_service', service });
    for (const topic of this.subscriptions.keys()) this.send({ op: 'unsubscribe', id: `subscribe:${topic}`, topic });
    this.closed = true;
    this.socket.close();
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: { op?: unknown; topic?: unknown; msg?: unknown; service?: unknown; id?: unknown; args?: unknown; level?: unknown };
    try {
      msg = JSON.parse(data) as typeof msg;
    } catch {
      return;
    }
    if (msg.op === 'publish' && typeof msg.topic === 'string') {
      for (const cb of this.subscriptions.get(msg.topic) ?? []) cb(msg.msg);
    } else if (msg.op === 'call_service' && typeof msg.service === 'string') {
      void this.answer(msg.service, msg.id, msg.args);
    } else if (msg.op === 'status') {
      this.status.push({ level: String(msg.level ?? ''), msg: String(msg.msg ?? '') });
      if (this.status.length > 50) this.status.shift();
    }
  }

  private async answer(service: string, id: unknown, args: unknown): Promise<void> {
    const handler = this.services.get(service);
    const reply = (result: boolean, values: Record<string, unknown>) => this.send({ op: 'service_response', service, ...(id !== undefined ? { id } : {}), result, values });
    if (!handler) {
      reply(false, {});
      return;
    }
    try {
      const values = await handler(args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {});
      reply(true, values);
    } catch (e) {
      reply(false, { message: e instanceof Error ? e.message : String(e) });
    }
  }
}
