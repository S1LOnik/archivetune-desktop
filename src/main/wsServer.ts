/**
 * wsServer.ts — Zero-dependency RFC 6455 WebSocket server over Node http.Server
 *
 * Supports:
 * - Handshake upgrade validation & Sec-WebSocket-Accept
 * - Text frames up to 4 MB (with fragmentation support)
 * - Ping/Pong & Close control frames
 * - Unmasked server -> client JSON text frame broadcasting
 */

import http from 'http';
import net from 'net';
import crypto from 'crypto';
import { EventEmitter } from 'events';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024; // 4 MB

export interface WsClient<TAuth = unknown> {
  id: string;
  socket: net.Socket;
  auth: TAuth;
  isAlive: boolean;
  sendJson: (payload: unknown) => boolean | void;
  close: (code?: number, reason?: string) => void;
}

interface InternalClient<TAuth> extends WsClient<TAuth> {
  buffer: Buffer;
  fragments: Buffer[];
  fragmentOpcode: number | null;
  closed: boolean;
}

export type WsAuthenticator<TAuth> = (
  req: http.IncomingMessage
) => TAuth | null | undefined;

export class ZeroDepWsServer<TAuth = unknown> extends EventEmitter {
  private clients = new Set<InternalClient<TAuth>>();
  private server: http.Server;
  private pathPrefix: string;
  private authenticate: WsAuthenticator<TAuth>;
  private upgradeHandler: (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => void;

  constructor(
    server: http.Server,
    options: {
      pathPrefix?: string;
      authenticate: WsAuthenticator<TAuth>;
    }
  ) {
    super();
    this.server = server;
    this.pathPrefix = options.pathPrefix ?? '/ws/connect';
    this.authenticate = options.authenticate;

    this.upgradeHandler = (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    };
    this.server.on('upgrade', this.upgradeHandler);
  }

  private handleUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer) {
    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0];
    if (pathname !== this.pathPrefix) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsKey = req.headers['sec-websocket-key'];
    if (typeof wsKey !== 'string' || !wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const auth = this.authenticate(req);
    if (auth === null || auth === undefined) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + WS_MAGIC_GUID)
      .digest('base64');

    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ];
    socket.write(responseHeaders.join('\r\n'));
    socket.setNoDelay(true);

    const client: InternalClient<TAuth> = {
      id: crypto.randomUUID(),
      socket,
      auth,
      isAlive: true,
      buffer: head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
      fragments: [],
      fragmentOpcode: null,
      closed: false,
      sendJson: (payload: unknown) => {
        if (client.closed || client.socket.destroyed || !client.socket.writable) return false;
        const text = JSON.stringify(payload);
        return this.sendFrame(client.socket, 0x1, Buffer.from(text, 'utf8'));
      },
      close: (code = 1000, reason = '') => {
        this.closeClient(client, code, reason);
      },
    };

    this.clients.add(client);
    this.emit('connection', client, req);

    if (client.buffer.length > 0) {
      this.drainBuffer(client);
    }

    socket.on('data', (chunk: Buffer) => {
      if (client.closed) return;
      client.buffer = client.buffer.length > 0 ? Buffer.concat([client.buffer, chunk]) : chunk;
      this.drainBuffer(client);
    });

    socket.on('end', () => {
      this.cleanupClient(client);
    });

    socket.on('close', () => {
      this.cleanupClient(client);
    });

    socket.on('error', () => {
      this.cleanupClient(client);
    });
  }

  private drainBuffer(client: InternalClient<TAuth>) {
    while (client.buffer.length >= 2 && !client.closed) {
      const byte0 = client.buffer[0];
      const byte1 = client.buffer[1];

      const fin = (byte0 & 0x80) !== 0;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < offset + 2) return;
        payloadLen = client.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (client.buffer.length < offset + 8) return;
        const high = client.buffer.readUInt32BE(offset);
        const low = client.buffer.readUInt32BE(offset + 4);
        const bigLen = high * 0x100000000 + low;
        if (!Number.isSafeInteger(bigLen) || bigLen > MAX_PAYLOAD_BYTES) {
          this.closeClient(client, 1009, 'Message too big');
          return;
        }
        payloadLen = bigLen;
        offset += 8;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.closeClient(client, 1009, 'Message too big');
        return;
      }

      if (!masked) {
        // RFC 6455 requires client-to-server frames to be masked
        this.closeClient(client, 1002, 'Unmasked client frame');
        return;
      }

      if (client.buffer.length < offset + 4 + payloadLen) return;

      const maskKey = client.buffer.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.from(client.buffer.subarray(offset, offset + payloadLen));
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= maskKey[i & 3];
      }

      client.buffer = client.buffer.subarray(offset + payloadLen);
      client.isAlive = true;

      this.handleFrame(client, fin, opcode, payload);
    }
  }

  private handleFrame(
    client: InternalClient<TAuth>,
    fin: boolean,
    opcode: number,
    payload: Buffer
  ) {
    // Control frames (opcode >= 0x8)
    if (opcode === 0x8) {
      // Close frame
      let code = 1000;
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
      }
      this.closeClient(client, code, '');
      return;
    }

    if (opcode === 0x9) {
      // Ping -> Pong
      this.sendFrame(client.socket, 0xA, payload);
      return;
    }

    if (opcode === 0xA) {
      // Pong
      return;
    }

    // Data frames (text 0x1, binary 0x2, continuation 0x0)
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        if (opcode === 0x1) {
          this.emitTextMessage(client, payload.toString('utf8'));
        }
      } else {
        client.fragmentOpcode = opcode;
        client.fragments = [payload];
      }
      return;
    }

    if (opcode === 0x0 && client.fragmentOpcode !== null) {
      client.fragments.push(payload);
      const totalSize = client.fragments.reduce((sum, b) => sum + b.length, 0);
      if (totalSize > MAX_PAYLOAD_BYTES) {
        client.fragments = [];
        client.fragmentOpcode = null;
        this.closeClient(client, 1009, 'Message too big');
        return;
      }
      if (fin) {
        const full = Buffer.concat(client.fragments);
        const origOpcode = client.fragmentOpcode;
        client.fragments = [];
        client.fragmentOpcode = null;
        if (origOpcode === 0x1) {
          this.emitTextMessage(client, full.toString('utf8'));
        }
      }
    }
  }

  private emitTextMessage(client: InternalClient<TAuth>, text: string) {
    try {
      const parsed = JSON.parse(text);
      this.emit('message', client, parsed);
    } catch {
      this.emit('parseError', client, text);
    }
  }

  private sendFrame(socket: net.Socket, opcode: number, payload: Buffer): boolean {
    if (socket.destroyed || !socket.writable) return false;
    const len = payload.length;
    let header: Buffer;

    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeUInt32BE(0, 2);
      header.writeUInt32BE(len, 6);
    }

    try {
      socket.write(Buffer.concat([header, payload]));
      return true;
    } catch {
      /* ignore broken pipe */
      return false;
    }
  }

  private closeClient(client: InternalClient<TAuth>, code = 1000, reason = '') {
    if (client.closed) return;
    client.closed = true;
    const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123);
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this.sendFrame(client.socket, 0x8, payload);
    try {
      client.socket.end();
      client.socket.destroy();
    } catch {
      /* ignore */
    }
    this.cleanupClient(client);
  }

  private cleanupClient(client: InternalClient<TAuth>) {
    if (!this.clients.has(client)) return;
    client.closed = true;
    this.clients.delete(client);
    this.emit('disconnect', client);
  }

  public broadcastJson(payload: unknown, excludeClientId?: string) {
    for (const client of this.clients) {
      if (excludeClientId && client.id === excludeClientId) continue;
      client.sendJson(payload);
    }
  }

  public getClients(): Array<WsClient<TAuth>> {
    return Array.from(this.clients);
  }

  public closeAll() {
    this.server.removeListener('upgrade', this.upgradeHandler);
    for (const client of Array.from(this.clients)) {
      this.closeClient(client, 1001, 'Server shutting down');
    }
  }
}
