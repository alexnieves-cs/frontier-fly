// A stand-in for rosbridge with a ROS 2 node behind it (tests/unit/labAutopilot.test.ts): it answers every
// scan with the same /cmd_vel. In a process of its own because the engine blocks its thread on each step.
// Only the part of RFC 6455 the client uses: text frames, no fragments.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import process from 'node:process';

const got = [];
const server = createServer((socket) => {
  let open = false;
  let buf = Buffer.alloc(0);
  socket.on('error', () => undefined);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (!open) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const key = /sec-websocket-key: (.+)\r\n/iu.exec(buf.toString())[1].trim();
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      buf = buf.subarray(end + 4);
      open = true;
    }
    while (buf.length >= 6) {
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) [len, at] = [buf.readUInt16BE(2), 4];
      else if (len === 127) [len, at] = [Number(buf.readBigUInt64BE(2)), 10];
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4);
      const text = Buffer.from(buf.subarray(at + 4, at + 4 + len).map((b, i) => b ^ mask[i % 4])).toString();
      const op = buf[0] & 0xf;
      buf = buf.subarray(at + 4 + len);
      if (op !== 1) continue;
      const m = JSON.parse(text);
      got.push(m);
      if (m.op !== 'publish' || !m.topic.endsWith('/scan')) continue;
      const zero = { x: 0, y: 0, z: 0 };
      const out = Buffer.from(JSON.stringify({ op: 'publish', topic: m.topic.replace('/scan', '/cmd_vel'), msg: { linear: { ...zero, x: 0.3 }, angular: zero } }));
      socket.write(Buffer.concat([Buffer.from([0x81, 126, out.length >> 8, out.length & 0xff]), out]));
    }
  });
});
server.listen(0, '127.0.0.1', () => process.send({ url: `ws://127.0.0.1:${server.address().port}` }));
process.on('message', () => process.send({ got }));
process.on('disconnect', () => process.exit(0));
