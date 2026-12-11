import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// The embeddable player (docs/EMBED.md): the two-line embed on a blank page from another origin, the message API
// spoken by hand to a bare iframe, and a replay the host page serves itself. The player is the preview server's
// (127.0.0.1:4173); the host pages come from a server of their own on another port, so every embed here is
// cross-origin, as on someone else's site.

const PLAYER = 'http://127.0.0.1:4173';

/** The scoreboard's room flight for the planner (the embed's default flight). */
const committed = JSON.parse(readFileSync('bench/results/planner.json', 'utf8')) as { episodes: Record<string, unknown>[] };
const ROOM = committed.episodes.find((e) => e.task === 'room')!;

let host: Server;
let hostUrl = '';
const pages = new Map<string, { type: string; body: string | Buffer }>();

test.beforeAll(async () => {
  host = createServer((req, res) => {
    const page = pages.get(req.url ?? '');
    if (req.url === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (!page) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Type', page.type);
    res.end(page.body);
  });
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
  hostUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
});

test.afterAll(() => host?.close());

function hostPage(path: string, body: string): string {
  pages.set(path, { type: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Someone's page</title></head><body>${body}</body></html>` });
  return `${hostUrl}${path}`;
}

/** Page errors and CSP reports in the host page and in the player frame. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  return problems;
}

test('two lines on a blank page from another origin fly the scoreboard flight', async ({ page }) => {
  test.setTimeout(120_000);
  const problems = watch(page);
  const url = hostPage(
    '/two-lines.html',
    `<script type="module" src="${PLAYER}/embed.js"></script>
<frontier-fly-player speed="16"></frontier-fly-player>
<script>
  window.events = [];
  const el = document.querySelector('frontier-fly-player');
  for (const n of ['ready', 'timeupdate', 'ended', 'error']) el.addEventListener(n, (e) => window.events.push(e.detail));
</script>`,
  );
  await page.goto(url);
  const frame = page.frameLocator('frontier-fly-player iframe');
  await expect(frame.locator('#app[data-ready="1"]')).toBeAttached({ timeout: 60_000 });
  await expect(frame.locator('.ffe-caption')).toContainText('Sensor-only planner');
  await page.waitForFunction(() => (window as unknown as { events: { type: string }[] }).events.some((e) => e.type === 'ended' || e.type === 'error'), null, { timeout: 90_000 });
  const events = await page.evaluate(() => (window as unknown as { events: Record<string, unknown>[] }).events);
  expect(events.find((e) => e.type === 'error')).toBeUndefined();
  const ready = events.find((e) => e.type === 'ready')!;
  expect(ready.source).toBe('live');
  expect(ready.metadata).toMatchObject({ task: 'room', seed: String(ROOM.seed), pilotId: 'planner' });
  expect(events.filter((e) => e.type === 'time').length).toBeGreaterThan(2);
  const ended = events.find((e) => e.type === 'ended')!;
  // The flight in the page is the committed one, field for field.
  expect(ended.episode).toEqual(ROOM);
  expect(ended.complete).toBe(true);
  expect(ended.duration).toBeCloseTo((ROOM.steps as number) * 0.05, 6);
  // The element exposes the same state.
  const state = await page.evaluate(() => {
    const el = document.querySelector('frontier-fly-player') as HTMLElement & { duration: number; currentTime: number; playing: boolean; speed: number; episode: unknown };
    return { duration: el.duration, t: el.currentTime, playing: el.playing, speed: el.speed, episode: el.episode };
  });
  expect(state).toEqual({ duration: ended.duration, t: ended.duration, playing: false, speed: 16, episode: ROOM });
  // The drawing is not blank: the path's cyan is on the canvas.
  const cyan = await frame.locator('canvas').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 120 && d[i + 1]! > 180 && d[i + 2]! > 220) n++;
    return n;
  });
  expect(cyan).toBeGreaterThan(200);
  expect(problems).toEqual([]);
});

test('a bare iframe answers the message API', async ({ page }) => {
  test.setTimeout(120_000);
  const problems = watch(page);
  const url = hostPage(
    '/by-hand.html',
    `<iframe id="p" title="Drone flight" src="${PLAYER}/embed.html?track=hard&task=large&pilot=planner-view&paused=1" width="640" height="400"></iframe>
<script>
  window.events = [];
  const frame = document.getElementById('p');
  const send = (body) => frame.contentWindow.postMessage({ protocol: 'frontier-fly-embed', v: 1, ...body }, '${PLAYER}');
  window.send = send;
  window.addEventListener('message', (e) => {
    if (e.source === frame.contentWindow && e.data && e.data.protocol === 'frontier-fly-embed') window.events.push(e.data);
  });
</script>`,
  );
  await page.goto(url);
  type Ev = { type: string; t?: number; playing?: boolean; rate?: number; duration?: number; complete?: boolean; metadata?: Record<string, string> };
  const events = () => page.evaluate(() => (window as unknown as { events: Ev[] }).events);
  await expect.poll(async () => (await events()).some((e) => e.type === 'ready'), { timeout: 60_000 }).toBe(true);
  const ready = (await events()).find((e) => e.type === 'ready')!;
  expect(ready.metadata).toMatchObject({ track: 'hard', task: 'large', seed: '93001', pilotId: 'planner-view' });
  // Paused by its link: time stands at 0.
  await page.waitForTimeout(500);
  expect((await events()).filter((e) => e.type === 'time').every((e) => e.t === 0 && !e.playing)).toBe(true);
  // Wait until the whole 120 s flight has been simulated, then steer it.
  await expect.poll(async () => (await events()).some((e) => e.type === 'time' && e.complete), { timeout: 60_000 }).toBe(true);
  const send = (body: Record<string, unknown>) => page.evaluate((b) => (window as unknown as { send: (b: unknown) => void }).send(b), body);
  await send({ type: 'seek', t: 60 });
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ type: 'time', t: 60, playing: false });
  await send({ type: 'speed', rate: 8 });
  await send({ type: 'play' });
  await expect.poll(async () => (await events()).filter((e) => e.type === 'time' && e.playing && (e.t ?? 0) > 62).length).toBeGreaterThan(0);
  await send({ type: 'pause' });
  await expect.poll(async () => (await events()).at(-1)).toMatchObject({ type: 'time', playing: false, rate: 8 });
  // Junk is ignored; hello re-sends ready.
  const before = (await events()).length;
  await page.evaluate(() => {
    const w = (document.getElementById('p') as HTMLIFrameElement).contentWindow!;
    w.postMessage({ type: 'play' }, '*');
    w.postMessage({ protocol: 'frontier-fly-embed', v: 1, type: 'seek', t: 'x' }, '*');
  });
  await page.waitForTimeout(400);
  expect((await events()).slice(before).filter((e) => e.playing)).toEqual([]);
  await send({ type: 'hello' });
  await expect.poll(async () => (await events()).slice(before).some((e) => e.type === 'ready')).toBe(true);
  expect(problems).toEqual([]);
});

test('a replay the host page serves plays through the element', async ({ page }) => {
  test.setTimeout(120_000);
  // A real flight log from the command line: the planner's first room test flight as MCAP.
  const dir = mkdtempSync(join(tmpdir(), 'ff-embed-'));
  execFileSync('npm', ['run', '-s', 'cli', '--', 'bench', '--pilot', 'planner', '--split', 'test', '--tasks', 'room', '--limit', '1', '--mcap', dir], { stdio: 'pipe' });
  const file = readdirSync(dir).find((f) => f.endsWith('.mcap'))!;
  pages.set('/logs/flight.mcap', { type: 'application/octet-stream', body: readFileSync(join(dir, file)) });
  const problems = watch(page);
  const url = hostPage(
    '/replay.html',
    `<script type="module" src="${PLAYER}/embed.js"></script>
<frontier-fly-player src="logs/flight.mcap" speed="16"></frontier-fly-player>
<script>
  window.events = [];
  const el = document.querySelector('frontier-fly-player');
  for (const n of ['ready', 'ended', 'error']) el.addEventListener(n, (e) => window.events.push(e.detail));
</script>`,
  );
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as { events: { type: string }[] }).events.some((e) => e.type === 'ended' || e.type === 'error'), null, { timeout: 60_000 });
  const events = await page.evaluate(() => (window as unknown as { events: Record<string, unknown>[] }).events);
  expect(events.find((e) => e.type === 'error')).toBeUndefined();
  const ended = events.find((e) => e.type === 'ended')!;
  expect(ended.source).toBe('replay');
  expect(ended.metadata).toMatchObject({ kind: 'bench-flight', task: 'room', seed: String(ROOM.seed), name: 'flight.mcap' });
  // The log carries its scored episode, and it is the scoreboard's.
  expect(ended.episode).toEqual(ROOM);
  await expect(page.frameLocator('frontier-fly-player iframe').locator('.ffe-time')).toHaveText('0:46 / 0:46');
  expect(problems).toEqual([]);
});

test('the player says what went wrong, and passes axe', async ({ page }) => {
  await page.goto(`${PLAYER}/embed.html?pilot=nobody`);
  await expect(page.locator('.ffe-status[data-kind="error"]')).toContainText('Unknown pilot "nobody"');
  await page.goto(`${PLAYER}/embed.html?replay=https://example.com/a.mcap`);
  await expect(page.locator('.ffe-status[data-kind="error"]')).toContainText('must point at a file on this site');
  await page.goto(`${PLAYER}/embed.html?paused=1`);
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached({ timeout: 60_000 });
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  // Keyboard: space plays, and the button says so.
  await page.locator('body').press(' ');
  await expect(page.locator('.ffe-bar button')).toHaveText('Pause');
});
