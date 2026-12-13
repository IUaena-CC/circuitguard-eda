import crypto from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export interface MinimalWebSocketClient {
  id: string;
  sendJson: (payload: unknown) => void;
  close: () => void;
}

export interface WebSocketHub {
  clientCount: () => number;
  broadcast: (payload: unknown) => void;
  closeAll: () => void;
}

function encodeWsFrame(opcode: number, payloadBuf: Buffer): Buffer {
  const len = payloadBuf.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function decodeWsFrames(
  buf: Buffer,
): { frames: Array<{ opcode: number; payload: Buffer }>; remaining: Buffer } {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;

  while (offset + 2 <= buf.length) {
    const b0 = buf[offset];
    const b1 = buf[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buf.length) break;
      payloadLen = buf.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buf.length) break;
      const bigLen = buf.readBigUInt64BE(cursor);
      if (bigLen > BigInt(10 * 1024 * 1024)) {
        throw new Error('WebSocket frame too large');
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buf.length) break;

    let payload = Buffer.allocUnsafe(payloadLen);
    if (masked) {
      const mask = buf.subarray(cursor, cursor + 4);
      cursor += 4;
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buf[cursor + i] ^ mask[i % 4];
      }
    } else {
      payload = Buffer.from(buf.subarray(cursor, cursor + payloadLen));
    }

    cursor += payloadLen;
    frames.push({ opcode, payload });
    offset = cursor;
  }

  return {
    frames,
    remaining: offset === 0 ? buf : Buffer.from(buf.subarray(offset)),
  };
}

/**
 * Attach a zero-dependency RFC 6455 WebSocket server onto an existing Node HTTP Server.
 */
export function attachWebSocketServer(
  server: Server,
  pathPrefix: string,
  authCheck: (req: IncomingMessage) => { ok: boolean; status: number; reason?: string },
): WebSocketHub {
  const clients = new Set<{ socket: Duplex; client: MinimalWebSocketClient }>();

  const pingInterval = setInterval(() => {
    for (const entry of clients) {
      if (!entry.socket.destroyed && entry.socket.writable) {
        try {
          entry.socket.write(encodeWsFrame(0x9, Buffer.from('cg-ping')));
        } catch {
          // ignore socket write error
        }
      }
    }
  }, 25_000);
  pingInterval.unref();

  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== pathPrefix) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const auth = authCheck(req);
      if (!auth.ok) {
        socket.write(
          `HTTP/1.1 ${auth.status} ${auth.reason ?? 'Unauthorized'}\r\nConnection: close\r\n\r\n`,
        );
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string' || !key) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(`${key}${WS_MAGIC_GUID}`, 'utf8')
        .digest('base64');

      const lines = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ];
      socket.write(lines.join('\r\n'));

      let buffer: Buffer = Buffer.alloc(0);
      const clientId = crypto.randomUUID();
      const sendJson = (payload: unknown) => {
        if (socket.destroyed || !socket.writable) return;
        const textBuf = Buffer.from(JSON.stringify(payload), 'utf8');
        socket.write(encodeWsFrame(0x1, textBuf));
      };
      const close = () => {
        if (!socket.destroyed) {
          try {
            socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
          } catch {
            // ignore
          }
          socket.destroy();
        }
      };

      const entry = { socket, client: { id: clientId, sendJson, close } };
      clients.add(entry);

      sendJson({
        type: 'ws_connected',
        clientId,
        timestamp: new Date().toISOString(),
      });

      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        try {
          const { frames, remaining } = decodeWsFrames(buffer);
          buffer = remaining;
          for (const frame of frames) {
            if (frame.opcode === 0x8) {
              close();
              clients.delete(entry);
              return;
            }
            if (frame.opcode === 0x9) {
              if (!socket.destroyed && socket.writable) {
                socket.write(encodeWsFrame(0xa, frame.payload));
              }
              continue;
            }
            if (frame.opcode === 0x1) {
              const rawText = frame.payload.toString('utf8').trim();
              try {
                const parsed = JSON.parse(rawText) as { type?: string };
                if (parsed?.type === 'ping') {
                  sendJson({ type: 'pong', timestamp: new Date().toISOString() });
                }
              } catch {
                // ignore malformed client messages
              }
            }
          }
        } catch {
          close();
          clients.delete(entry);
        }
      });

      const cleanup = () => {
        clients.delete(entry);
      };
      socket.on('close', cleanup);
      socket.on('error', cleanup);
    } catch {
      socket.destroy();
    }
  });

  return {
    clientCount: () => clients.size,
    broadcast: (payload: unknown) => {
      for (const entry of clients) {
        entry.client.sendJson(payload);
      }
    },
    closeAll: () => {
      clearInterval(pingInterval);
      for (const entry of Array.from(clients)) {
        entry.client.close();
        clients.delete(entry);
      }
    },
  };
}
