/**
 * connectServer.ts — ArchiveTune Connect Hub (HTTP + RFC 6455 WebSocket + mDNS + UDP Beacon)
 *
 * Runs on 0.0.0.0:27481 (configurable), zero external npm dependencies.
 * Implements pairing, token auth, live PlaybackState sync, 1-click handoff,
 * remote control routing, and /api/connect/stats/sync.
 */

import { connect } from '../shared/core-manifest.json';
import { computeHandoffStartPositionSec } from '../shared/playerHelpers';
import http from 'http';
import dgram from 'dgram';
import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn, execFile, ChildProcess } from 'child_process';
import { ZeroDepWsServer, WsClient } from './wsServer';
import { StatsStore } from './statsStore';
import { ConnectLiveSync } from './connectLiveSync';
import {
  createClockSync,
  createQueueCrdt,
  generateNoiseKeypairNative,
  rankConnectEndpointsNative,
  spake2RoundtripDeriveKeyNative,
  type ClockSyncHandleLike,
  type NoiseKeypair,
  type QueueCrdtHandleLike,
} from './archivetuneCore';
import type {
  ConnectCapabilities,
  ConnectDeviceInfo,
  ConnectEndpoint,
  ConnectInfoResponse,
  ConnectInfoV2Response,
  ConnectServerStatus,
  DevicePlatform,
  LivePlaybackPatch,
  PairedDeviceRecord,
  PairRequest,
  PairResponse,
  PairV2FinishRequest,
  PairV2FinishResponse,
  PairV2StartRequest,
  PairV2StartResponse,
  PlaybackState,
  StatsSyncRequest,
  WsAssumePlaybackMessage,
  WsCommandMessage,
  WsDevicesUpdateMessage,
  WsErrorMessage,
  WsLiveSyncUpdateMessage,
  WsPauseForHandoffMessage,
  WsPongMessage,
  WsQueueOpMessage,
  WsStateUpdateMessage,
  WsStatsSyncHintMessage,
  WsHandoffMessage,
  WsHandoffStatusMessage,
  ConnectTrack,
  WsTransferRequestMessage,
  WsWelcomeMessage,
  WsWireMessage,
} from '../shared/connectProtocol';

const UDP_BEACON_PORT = connect.beaconPort;
const V1 = connect.version as 1;
const V2 = connect.extensionVersion as 2;
const UDP_BEACON_INTERVAL_MS = 5000;
const RECONNECT_GRACE_MS = 1500;
const MAX_HTTP_BODY_BYTES = 8 * 1024 * 1024; // 8 MB for stats sync batches

interface ConnectConfigFile {
  schemaVersion: 1;
  enabled: boolean;
  deviceId: string;
  deviceName: string;
  port: number;
  pairingPin: string;
  autoTrustLocalNetwork: boolean;
  pairedDevices: PairedDeviceRecord[];
}

export interface ConnectServerHooks {
  onStatusChange?: (status: ConnectServerStatus) => void;
  onRemoteCommand?: (cmd: WsCommandMessage) => void;
  onHandoffFailure?: (error: string) => void;
  onPauseForHandoff?: (msg: WsPauseForHandoffMessage) => void | boolean;
  localCopy?: (track: ConnectTrack, expected?: string) => Promise<{ id: string; hash: string } | undefined>;
  onAssumePlayback?: (msg: WsAssumePlaybackMessage) => void;
  onStatsUpdated?: () => void;
  onQueueOp?: (msg: WsQueueOpMessage) => void;
  onLiveSync?: (msg: WsLiveSyncUpdateMessage) => void;
  resolveCacheFile?: (atid: string) => { filePath: string; mimeType?: string } | null;
  onRemotePlaybackState?: (remoteStates: Map<string, PlaybackState>, desktopState: PlaybackState) => void;
}

interface PendingPairV2Session {
  sessionId: string;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  clientPublicKeyHex?: string;
  expiresAtMs: number;
}

const MAX_LEASE_MS = connect.maxLeaseMs;

export class ConnectServer {
  private readonly userDataDir: string;
  private configPath: string;
  private config: ConnectConfigFile;
  private statsStore: StatsStore;
  private hooks: ConnectServerHooks;
  private noiseKeypair: NoiseKeypair | null;
  private clockSync: ClockSyncHandleLike | null;
  private queueCrdt: QueueCrdtHandleLike | null;
  private pendingPairV2Sessions = new Map<string, PendingPairV2Session>();
  private cachedTailscaleIps: string[] = [];

  private httpServer: http.Server | null = null;
  private wsServer: ZeroDepWsServer<PairedDeviceRecord> | null = null;
  private udpSocket: dgram.Socket | null = null;
  private udpTimer: NodeJS.Timeout | null = null;
  private avahiProc: ChildProcess | null = null;

  private running = false;
  private lastError: string | null = null;

  private activeDeviceId: string | null = null;
  private desktopState: PlaybackState;
  private readonly liveSync = new ConnectLiveSync(update => this.deliverLiveSync(update));
  private reconnectTimers = new Map<string, NodeJS.Timeout>();
  private remoteStates = new Map<string, PlaybackState>();
  private connectedClients = new Map<
    string,
    {
      client: WsClient<PairedDeviceRecord>;
      deviceId: string;
      deviceName: string;
      platform: DevicePlatform;
      lastSeenAtMs: number;
      transactional?: boolean;
      liveSequence?: number;
    }
  >();

  constructor(userDataDir: string, statsStore: StatsStore, hooks: ConnectServerHooks = {}) {
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, 'connect_config.json');
    this.statsStore = statsStore;
    this.hooks = hooks;
    this.config = this.loadOrInitConfig();
    this.noiseKeypair = generateNoiseKeypairNative();
    this.clockSync = createClockSync();
    this.queueCrdt = createQueueCrdt(this.config.deviceId);
    this.statsStore.setDeviceId(this.config.deviceId);
    this.activeDeviceId = this.config.deviceId;
    this.desktopState = {
      deviceId: this.config.deviceId,
      deviceName: this.config.deviceName,
      platform: 'desktop',
      isActive: true,
      currentTrack: null,
      positionMs: 0,
      updatedAtMs: Date.now(),
      isPlaying: false,
      queue: [],
      currentIndex: -1,
      volume: 0.8,
      repeatMode: 'off',
      shuffle: false,
    };
  }

  private generatePin(): string {
    return String(crypto.randomInt(100000, 1000000));
  }

  private loadOrInitConfig(): ConnectConfigFile {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<ConnectConfigFile>;
        if (parsed && typeof parsed.deviceId === 'string') {
          return {
            schemaVersion: 1,
            enabled: parsed.enabled ?? true,
            deviceId: parsed.deviceId,
            deviceName: parsed.deviceName || os.hostname() || 'ArchiveTune Desktop',
            port: typeof parsed.port === 'number' && parsed.port > 0 ? parsed.port : connect.defaultPort,
            pairingPin:
              typeof parsed.pairingPin === 'string' && /^\d{6}$/.test(parsed.pairingPin)
                ? parsed.pairingPin
                : this.generatePin(),
            autoTrustLocalNetwork: Boolean(parsed.autoTrustLocalNetwork),
            pairedDevices: Array.isArray(parsed.pairedDevices) ? parsed.pairedDevices : [],
          };
        }
      }
    } catch (err) {
      console.error('[ConnectServer] Failed to load connect_config.json:', err);
    }

    const fresh: ConnectConfigFile = {
      schemaVersion: 1,
      enabled: true,
      deviceId: crypto.randomUUID(),
      deviceName: os.hostname() || 'ArchiveTune Desktop',
      port: connect.defaultPort,
      pairingPin: this.generatePin(),
      autoTrustLocalNetwork: false,
      pairedDevices: [],
    };
    this.saveConfig(fresh);
    return fresh;
  }

  private saveConfig(cfg = this.config) {
    try {
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.configPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
      fs.renameSync(tmp, this.configPath);
    } catch (err) {
      console.error('[ConnectServer] Failed to save connect_config.json:', err);
    }
  }

  public getDeviceId(): string {
    return this.config.deviceId;
  }

  public getDeviceLookup(): Map<string, { deviceName: string; platform: DevicePlatform }> {
    const map = new Map<string, { deviceName: string; platform: DevicePlatform }>();
    map.set(this.config.deviceId, {
      deviceName: this.config.deviceName,
      platform: 'desktop',
    });
    for (const dev of this.config.pairedDevices) {
      map.set(dev.deviceId, {
        deviceName: dev.deviceName,
        platform: dev.platform,
      });
    }
    for (const conn of this.connectedClients.values()) {
      map.set(conn.deviceId, {
        deviceName: conn.deviceName,
        platform: conn.platform,
      });
    }
    return map;
  }

  public async start(): Promise<void> {
    if (!this.config.enabled) {
      this.stop();
      return;
    }
    if (this.running) return;

    this.lastError = null;
    await new Promise<void>((resolve) => {
      const server = http.createServer((req, res) => {
        this.handleHttpRequest(req, res).catch((err) => {
          console.error('[ConnectServer] HTTP handler error:', err);
          if (!res.headersSent) {
            this.sendJson(res, 500, { error: 'INTERNAL_ERROR' });
          }
        });
      });

      server.on('error', (err: NodeJS.ErrnoException) => {
        this.lastError = err.message;
        this.running = false;
        console.error('[ConnectServer] HTTP server error:', err.message);
        this.emitStatus();
        resolve();
      });

      this.wsServer = new ZeroDepWsServer<PairedDeviceRecord>(server, {
        pathPrefix: '/ws/connect',
        authenticate: (req) => this.authenticateWsRequest(req),
      });

      this.wsServer.on('connection', (client: WsClient<PairedDeviceRecord>) => {
        this.handleWsConnection(client);
      });

      this.wsServer.on('message', (client: WsClient<PairedDeviceRecord>, msg: WsWireMessage) => {
        this.handleWsMessage(client, msg);
      });

      this.wsServer.on('disconnect', (client: WsClient<PairedDeviceRecord>) => {
        this.handleWsDisconnect(client);
      });

      server.listen(this.config.port, '0.0.0.0', () => {
        this.httpServer = server;
        this.running = true;
        void this.refreshTailscaleIps();
        this.startDiscovery();
        this.emitStatus();
        resolve();
      });
    });
  }

  public stop() {
    this.rollback('Server stopped');
    this.liveSync.stop();
    this.stopDiscovery();
    if (this.connectedClients.size > 0) {
      const lastSeenAtMs = Date.now();
      for (const { client } of this.connectedClients.values()) {
        client.auth.lastSeenAtMs = lastSeenAtMs;
      }
      this.connectedClients.clear();
      this.saveConfig();
    }
    if (this.wsServer) {
      this.wsServer.closeAll();
      this.wsServer = null;
    }
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        /* ignore */
      }
      this.httpServer = null;
    }
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    this.remoteStates.clear();
    this.setActiveDevice(this.config.deviceId);
    this.running = false;
    this.emitStatus();
  }

  private startDiscovery() {
    // 1. mDNS via avahi-publish-service (if available)
    try {
      this.avahiProc = spawn(
        'avahi-publish-service',
        [
          '-s',
          this.config.deviceName,
          '_archivetune._tcp',
          String(this.config.port),
          'v=1',
          `deviceId=${this.config.deviceId}`,
          `name=${this.config.deviceName}`,
          'platform=desktop',
        ],
        { stdio: 'ignore' }
      );
      this.avahiProc.on('error', () => {
        this.avahiProc = null;
      });
      this.avahiProc.on('exit', () => {
        this.avahiProc = null;
      });
    } catch {
      this.avahiProc = null;
    }

    // 2. UDP broadcast beacon fallback on port 27482 (all IPv4 subnets + 255.255.255.255)
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {
        /* ignore UDP beacon errors in restricted environments */
      });
      this.udpSocket = sock;

      const sendBeacon = () => {
        if (!this.udpSocket || this.udpSocket !== sock || !this.running) return;
        const packet = Buffer.from(
          JSON.stringify({
            type: 'archivetune_beacon',
            v: 1,
            deviceId: this.config.deviceId,
            deviceName: this.config.deviceName,
            port: this.config.port,
          }),
          'utf8'
        );
        const targets = getBroadcastAddresses();
        for (const targetIp of targets) {
          try {
            sock.send(packet, 0, packet.length, UDP_BEACON_PORT, targetIp);
          } catch {
            /* ignore per-interface send errors */
          }
        }
      };

      sock.bind(() => {
        if (!this.running || this.udpSocket !== sock) return;
        try {
          sock.setBroadcast(true);
        } catch {
          /* ignore */
        }
        sendBeacon();
        if (this.udpTimer) clearInterval(this.udpTimer);
        this.udpTimer = setInterval(sendBeacon, UDP_BEACON_INTERVAL_MS);
      });
    } catch {
      this.udpSocket = null;
    }
  }

  private stopDiscovery() {
    if (this.avahiProc) {
      try {
        this.avahiProc.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      this.avahiProc = null;
    }
    if (this.udpTimer) {
      clearInterval(this.udpTimer);
      this.udpTimer = null;
    }
    if (this.udpSocket) {
      try {
        this.udpSocket.close();
      } catch {
        /* ignore */
      }
      this.udpSocket = null;
    }
  }

  private authenticateToken(token: string | null | undefined): PairedDeviceRecord | null {
    if (!token) return null;
    return this.config.pairedDevices.find((d) => d.authToken === token) ?? null;
  }

  private extractBearerToken(req: http.IncomingMessage): string | null {
    const authHeader = req.headers['authorization'];
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    return null;
  }

  private authenticateWsRequest(req: http.IncomingMessage): PairedDeviceRecord | null {
    const urlObj = new URL(req.url ?? '/', 'http://localhost');
    const queryToken = urlObj.searchParams.get('token');
    const token = queryToken || this.extractBearerToken(req);
    return this.authenticateToken(token);
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const method = (req.method ?? 'GET').toUpperCase();
    const urlObj = new URL(req.url ?? '/', 'http://localhost');
    const pathname = urlObj.pathname;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Range');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Security fix (#2/#3): reject query-string ?token= on regular HTTP endpoints.
    // WS upgrade requests still support ?token= via authenticateWsRequest().
    if (urlObj.searchParams.has('token')) {
      this.sendJson(res, 401, { error: 'QUERY_TOKEN_NOT_ALLOWED' });
      return;
    }

    if (method === 'GET' && pathname === '/api/connect/info') {
      const trusted =
        this.config.autoTrustLocalNetwork && isLocalOrTailscaleIp(req.socket.remoteAddress);
      const info: ConnectInfoResponse = {
        protocolVersion: V1,
        deviceId: this.config.deviceId,
        deviceName: this.config.deviceName,
        platform: 'desktop',
        port: this.config.port,
        autoTrustLocalNetwork: this.config.autoTrustLocalNetwork,
        requiresPin: !trusted,
      };
      this.sendJson(res, 200, info);
      return;
    }

    if (method === 'GET' && pathname === '/api/connect/v2/info') {
      const trusted =
        this.config.autoTrustLocalNetwork && isLocalOrTailscaleIp(req.socket.remoteAddress);
      const infoV2: ConnectInfoV2Response = {
        protocolVersion: V2,
        deviceId: this.config.deviceId,
        deviceName: this.config.deviceName,
        platform: 'desktop',
        appVersion: '2.0.0',
        requiresPin: !trusted,
        autoTrustLocalNetwork: this.config.autoTrustLocalNetwork,
        endpoints: this.getRankedEndpoints(),
        capabilities: this.getCapabilities(),
        publicKeyHex: this.noiseKeypair?.publicKeyHex ?? null,
        publicKeyFingerprint: this.noiseKeypair?.fingerprint ?? null,
      };
      this.sendJson(res, 200, infoV2);
      return;
    }

    if (method === 'GET' && pathname === '/api/connect/status') {
      const trusted =
        isLocalOrTailscaleIp(req.socket.remoteAddress) ||
        Boolean(this.authenticateWsRequest(req));
      if (!trusted) {
        this.sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      this.sendJson(res, 200, this.getStatus());
      return;
    }

    if (method === 'POST' && pathname === '/api/connect/v2/pair/start') {
      const body = await this.readJsonBody<PairV2StartRequest>(req);
      if (!body || !body.deviceId || !body.deviceName || body.deviceId === this.config.deviceId) {
        this.sendJson(res, 400, { error: 'INVALID_REQUEST' });
        return;
      }
      const now = Date.now();
      for (const [sid, sess] of this.pendingPairV2Sessions.entries()) {
        if (sess.expiresAtMs <= now) this.pendingPairV2Sessions.delete(sid);
      }
      const sessionId = crypto.randomUUID();
      const expiresAtMs = now + 2 * 60_000;
      this.pendingPairV2Sessions.set(sessionId, {
        sessionId,
        deviceId: body.deviceId,
        deviceName: body.deviceName,
        platform: body.platform === 'desktop' || body.platform === 'rpi' ? body.platform : 'android',
        clientPublicKeyHex: body.clientPublicKeyHex,
        expiresAtMs,
      });
      const resp: PairV2StartResponse = {
        sessionId,
        serverDeviceId: this.config.deviceId,
        serverPublicKeyHex: this.noiseKeypair?.publicKeyHex ?? '',
        serverFingerprint: this.noiseKeypair?.fingerprint ?? '',
        expiresAtMs,
      };
      this.sendJson(res, 200, resp);
      return;
    }

    if (method === 'POST' && pathname === '/api/connect/v2/pair/finish') {
      const body = await this.readJsonBody<PairV2FinishRequest>(req);
      if (!body || !body.sessionId) {
        this.sendJson(res, 400, { error: 'INVALID_REQUEST' });
        return;
      }
      const session = this.pendingPairV2Sessions.get(body.sessionId);
      if (!session || session.expiresAtMs <= Date.now()) {
        this.pendingPairV2Sessions.delete(body.sessionId);
        this.sendJson(res, 404, { error: 'PAIR_SESSION_EXPIRED' });
        return;
      }

      const trusted =
        this.config.autoTrustLocalNetwork && isLocalOrTailscaleIp(req.socket.remoteAddress);
      const pinValid = typeof body.pin === 'string' && body.pin.trim() === this.config.pairingPin;
      if (!trusted && !pinValid) {
        this.sendJson(res, 401, { error: 'INVALID_PIN' });
        return;
      }

      this.pendingPairV2Sessions.delete(body.sessionId);
      const effectivePin = pinValid ? body.pin.trim() : this.config.pairingPin;
      const sessionKeyHex =
        spake2RoundtripDeriveKeyNative(effectivePin, session.deviceId, this.config.deviceId) ??
        crypto.createHash('sha256').update(`${effectivePin}:${session.deviceId}:${this.config.deviceId}`).digest('hex');

      const authToken = this.registerPairedDevice(
        session.deviceId,
        session.deviceName,
        session.platform,
      );
      const resp: PairV2FinishResponse = {
        authToken,
        sessionKeyHex,
        serverDeviceId: this.config.deviceId,
        serverDeviceName: this.config.deviceName,
        serverPlatform: 'desktop',
        serverFingerprint: this.noiseKeypair?.fingerprint ?? '',
      };
      this.sendJson(res, 200, resp);
      return;
    }

    if (method === 'POST' && pathname === '/api/connect/pair') {
      const body = await this.readJsonBody<PairRequest>(req);
      if (!body || !body.deviceId || !body.deviceName || body.deviceId === this.config.deviceId) {
        this.sendJson(res, 400, { error: 'INVALID_REQUEST' });
        return;
      }

      const trusted =
        this.config.autoTrustLocalNetwork && isLocalOrTailscaleIp(req.socket.remoteAddress);
      const pinValid = typeof body.pin === 'string' && body.pin.trim() === this.config.pairingPin;

      if (!trusted && !pinValid) {
        this.sendJson(res, 401, { error: 'INVALID_PIN' });
        return;
      }

      const authToken = this.registerPairedDevice(
        body.deviceId,
        body.deviceName,
        body.platform === 'desktop' || body.platform === 'rpi' ? body.platform : 'android',
      );

      const resp: PairResponse = {
        authToken,
        serverDeviceId: this.config.deviceId,
        serverDeviceName: this.config.deviceName,
        protocolVersion: V1,
      };
      this.sendJson(res, 200, resp);
      return;
    }

    // Protected endpoints require Bearer token
    const token = this.extractBearerToken(req);
    const authedDevice = this.authenticateToken(token);
    if (!authedDevice) {
      this.sendJson(res, 401, { error: 'UNAUTHORIZED' });
      return;
    }

    if (method === 'POST' && pathname === '/api/connect/unpair') {
      this.unpairDevice(authedDevice.deviceId);
      this.sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname === '/api/connect/state') {
      this.sendJson(res, 200, {
        activeDeviceId: this.activeDeviceId,
        devices: this.getDevicesList(),
        states: this.getAllStatesRecord(),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/connect/stats/sync') {
      const body = await this.readJsonBody<StatsSyncRequest>(req);
      if (!body || typeof body.deviceId !== 'string') {
        this.sendJson(res, 400, { error: 'INVALID_REQUEST' });
        return;
      }
      const response = this.statsStore.sync(body);
      this.sendJson(res, 200, response);
      this.hooks.onStatsUpdated?.();
      this.emitStatus();
      return;
    }

    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/api/connect/v2/cache/')) {
      const encodedAtid = pathname.slice('/api/connect/v2/cache/'.length);
      if (!encodedAtid) {
        this.sendJson(res, 400, { error: 'INVALID_REQUEST' });
        return;
      }
      let atid: string;
      try {
        atid = decodeURIComponent(encodedAtid);
      } catch {
        this.sendJson(res, 400, { error: 'INVALID_REQUEST' });
        return;
      }
      this.serveCacheFile(req, res, atid, method === 'HEAD');
      return;
    }

    this.sendJson(res, 404, { error: 'NOT_FOUND' });
  }

  private pruneOfflineDuplicates(peer: PairedDeviceRecord): boolean {
    const devices = this.config.pairedDevices;
    this.config.pairedDevices = devices.filter((paired) => {
      if (paired.deviceId === peer.deviceId || paired.deviceName !== peer.deviceName ||
          paired.platform !== peer.platform) return true;
      for (const conn of this.connectedClients.values()) {
        if (conn.deviceId === paired.deviceId && this.isClientConnected(conn)) return true;
      }
      this.clearReconnectTimer(paired.deviceId);
      this.remoteStates.delete(paired.deviceId);
      if (this.activeDeviceId === paired.deviceId) this.setActiveDevice(this.config.deviceId);
      return false;
    });
    return devices.length !== this.config.pairedDevices.length;
  }

  private registerPairedDevice(
    deviceId: string,
    deviceName: string,
    platform: DevicePlatform,
  ): string {
    const authToken = crypto.randomBytes(32).toString('hex');
    const existingIdx = this.config.pairedDevices.findIndex((d) => d.deviceId === deviceId);
    const record: PairedDeviceRecord = {
      deviceId,
      deviceName,
      platform,
      authToken,
      pairedAtMs: Date.now(),
    };
    if (existingIdx >= 0) {
      record.lastSeenAtMs = this.config.pairedDevices[existingIdx].lastSeenAtMs;
      this.config.pairedDevices[existingIdx] = record;
      for (const { client } of this.connectedClients.values()) {
        if (client.auth.deviceId === record.deviceId) {
          this.handleWsDisconnect(client);
          client.close(1000, 'Replaced by new pairing');
        }
      }
    } else {
      this.config.pairedDevices.push(record);
    }
    this.pruneOfflineDuplicates(record);
    this.saveConfig();
    this.broadcastDevicesUpdate();
    this.emitStatus();
    return authToken;
  }

  private resolveLocalCacheFile(atid: string): { filePath: string; mimeType?: string } | null {
    const fromHook = this.hooks.resolveCacheFile?.(atid);
    if (fromHook && fs.existsSync(fromHook.filePath)) {
      return fromHook;
    }
    const key = crypto.createHash('sha256').update(atid).digest('hex');
    for (const dirName of ['offline-audio', 'playback-cache']) {
      const candidate = path.join(this.userDataDir, dirName, `${key}.mka`);
      if (fs.existsSync(candidate)) {
        return { filePath: candidate, mimeType: 'audio/x-matroska' };
      }
    }
    return null;
  }

  private serveCacheFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    atid: string,
    headOnly: boolean,
  ) {
    const resolved = this.resolveLocalCacheFile(atid);
    if (!resolved) {
      this.sendJson(res, 404, { error: 'CACHE_MISS' });
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved.filePath);
    } catch {
      this.sendJson(res, 404, { error: 'CACHE_MISS' });
      return;
    }
    const total = stat.size;
    const contentType = resolved.mimeType ?? 'application/octet-stream';
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);

    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const [startRaw, endRaw] = rangeHeader.slice(6).split('-');
      const start = startRaw ? Number.parseInt(startRaw, 10) : 0;
      const end = endRaw ? Number.parseInt(endRaw, 10) : total - 1;
      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        end < start ||
        start >= total
      ) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const clampedEnd = Math.min(end, total - 1);
      const chunkLen = clampedEnd - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${clampedEnd}/${total}`,
        'Content-Length': String(chunkLen),
      });
      if (headOnly) {
        res.end();
        return;
      }
      fs.createReadStream(resolved.filePath, { start, end: clampedEnd }).pipe(res);
      return;
    }

    res.writeHead(200, { 'Content-Length': String(total) });
    if (headOnly) {
      res.end();
      return;
    }
    fs.createReadStream(resolved.filePath).pipe(res);
  }

  private closeStaleConnectionsForDevice(deviceId: string, exceptClientId?: string) {
    for (const [otherClientId, other] of this.connectedClients.entries()) {
      if (other.deviceId === deviceId && otherClientId !== exceptClientId) {
        this.cancelForDevice(deviceId);
        this.connectedClients.delete(otherClientId);
        other.client.close(1000, 'Replaced by newer connection');
      }
    }
  }

  private isClientConnected(entry: { client: WsClient<PairedDeviceRecord> }): boolean {
    const sock = entry.client.socket;
    if (sock && (sock.destroyed || !sock.writable)) {
      return false;
    }
    return true;
  }

  private handleWsConnection(client: WsClient<PairedDeviceRecord>) {
    // Replace any stale socket for the same deviceId immediately on connect
    // so rapid reconnects never leave duplicate or stale entries.
    this.closeStaleConnectionsForDevice(client.auth.deviceId, client.id);
    this.clearReconnectTimer(client.auth.deviceId);
    if (this.pruneOfflineDuplicates(client.auth)) this.saveConfig();

    // Wait for `hello` message to register device state
    this.connectedClients.set(client.id, {
      client,
      deviceId: client.auth.deviceId,
      deviceName: client.auth.deviceName,
      platform: client.auth.platform,
      lastSeenAtMs: Date.now(),
    });
  }

  private handleWsDisconnect(client: WsClient<PairedDeviceRecord>) {
    const entry = this.connectedClients.get(client.id);
    if (!entry) return;
    this.cancelForDevice(entry.deviceId);
    this.connectedClients.delete(client.id);

    // Keep playback ownership and state briefly so a reconnect can resume the session.
    const stillConnected = Array.from(this.connectedClients.values()).some(
      (c) => c.deviceId === entry.deviceId
    );
    if (!stillConnected) {
      const paired = this.config.pairedDevices.find((device) => device.deviceId === entry.deviceId);
      if (paired) {
        paired.lastSeenAtMs = Date.now();
        this.saveConfig();
      }
      if (this.remoteStates.has(entry.deviceId) || this.activeDeviceId === entry.deviceId) {
        const timer = setTimeout(() => {
          this.reconnectTimers.delete(entry.deviceId);
          this.remoteStates.delete(entry.deviceId);
          if (this.activeDeviceId === entry.deviceId) this.setActiveDevice(this.config.deviceId);
          this.broadcastDevicesUpdate();
          this.emitStatus();
        }, RECONNECT_GRACE_MS);
        this.reconnectTimers.set(entry.deviceId, timer.unref());
      }
    }

    this.broadcastDevicesUpdate();
    this.emitStatus();
  }

  private clearReconnectTimer(deviceId: string) {
    const timer = this.reconnectTimers.get(deviceId);
    if (timer) clearTimeout(timer);
    this.reconnectTimers.delete(deviceId);
  }

  private setActiveDevice(deviceId: string) {
    this.activeDeviceId = deviceId;
    this.desktopState.isActive = deviceId === this.config.deviceId;
    for (const [remoteId, state] of this.remoteStates) {
      state.isActive = remoteId === deviceId;
    }
  }

  private handleWsMessage(client: WsClient<PairedDeviceRecord>, msg: WsWireMessage) {
    if (!msg || typeof msg.type !== 'string') return;
    const entry = this.connectedClients.get(client.id);
    if (!entry) return;
    entry.lastSeenAtMs = Date.now();
    const { deviceId, deviceName, platform } = client.auth;
    const identity = { deviceId, deviceName, platform };

    switch (msg.type) {
      case 'offline_plan': {
        const state = this.remoteStates.get(deviceId);
        if (state && msg.version === 1 && Array.isArray(msg.decisions) &&
            msg.readyMs !== undefined && Number.isSafeInteger(msg.readyMs) && msg.readyMs >= 0) {
          state.offlineReadyMinutes = Math.floor(msg.readyMs / 60000);
          this.wsServer?.broadcastJson({ type: 'state_update', state });
          this.emitStatus();
        }
        break;
      }
      case 'error': {
        const tx = this.pendingTransfer;
        if (tx && tx.target === client && msg.refId === tx.id)
          this.rollback(msg.code === 'LOCAL_TRACK_UNSUPPORTED' ? 'Unsupported track' : 'Target rejected playback', msg.code);
        break;
      }
      case 'handoff':
        this.receiveHandoff(client, msg);
        break;
      case 'hello': {
        entry.transactional = msg.capabilities?.transactionalHandoff === true;
        // Close any stale socket for the same deviceId
        this.closeStaleConnectionsForDevice(deviceId, client.id);
        if (msg.capabilities?.liveSync === true) entry.liveSequence ??= 0;

        if (msg.state) {
          const wasActive = this.activeDeviceId === deviceId;
          if (
            this.canClaim(deviceId) && msg.state.isPlaying &&
            (msg.state.isActive || !this.desktopState.isPlaying) &&
            !wasActive
          ) {
            this.switchActiveDevice(deviceId, 'hello-active');
          }
          const previous = this.remoteStates.get(deviceId);
          const normalizedState: PlaybackState = {
            ...msg.state,
            ...identity,
            isActive: this.activeDeviceId === deviceId,
          };
          this.remoteStates.set(deviceId, normalizedState);
          if (entry.liveSequence === undefined && normalizedState.isActive) {
            this.updateLegacyLiveState(normalizedState, wasActive ? previous : undefined);
            this.liveSync.flush();
          }
        }

        const welcome: WsWelcomeMessage = {
          type: 'welcome',
          protocolVersion: msg.protocolVersion === V2 || entry.transactional ? V2 : V1,
          capabilities: this.getCapabilities(),
          serverTimeMs: Date.now(),
          activeDeviceId: this.activeDeviceId,
          devices: this.getDevicesList(),
          states: this.getAllStatesRecord(),
          liveSync: entry.liveSequence !== undefined ? this.liveSync.snapshot() : undefined,
        };
        client.sendJson(welcome);
        this.broadcastDevicesUpdate();
        this.emitStatus();
        break;
      }

      case 'ping': {
        const rawOffset = this.clockSync?.estimatedOffsetMs() ?? 0;
        const clockOffsetMs = Number.isFinite(rawOffset) ? rawOffset : 0;
        const pong: WsPongMessage = {
          type: 'pong',
          clientSentAtMs: msg.clientSentAtMs,
          serverTimeMs: Date.now(),
          clockOffsetMs,
        };
        client.sendJson(pong);
        break;
      }

      case 'queue_op': {
        if (!msg.opJson) return;
        const applied = this.queueCrdt?.applyOpJson(msg.opJson) ?? false;
        const materialized = applied ? this.queueCrdt?.materializeJson() : undefined;
        const outbound: WsQueueOpMessage = {
          type: 'queue_op',
          deviceId: msg.deviceId || deviceId,
          opJson: msg.opJson,
          materializedQueueJson: materialized,
        };
        this.wsServer?.broadcastJson(outbound, client.id);
        this.hooks.onQueueOp?.(outbound);
        break;
      }

      case 'state_update': {
        if (!msg.state) return;

        this.checkSource(deviceId, msg.state);
        const previous = this.remoteStates.get(deviceId);
        const wasActive = this.activeDeviceId === deviceId;
        if (
          this.canClaim(deviceId) && msg.state.isPlaying &&
          (msg.state.isActive || !this.desktopState.isPlaying) &&
          !wasActive
        ) {
          this.switchActiveDevice(deviceId, 'local-play');
          this.broadcastDevicesUpdate();
        }

        const normalizedState: PlaybackState = {
          ...msg.state,
          ...identity,
          isActive: this.activeDeviceId === deviceId,
        };
        this.remoteStates.set(deviceId, normalizedState);
        const tx = this.pendingTransfer;
        if (tx?.target === client) {
          tx.evidence = undefined;
          if (normalizedState.isPlaying && normalizedState.updatedAtMs >= tx.frame.startAtMs &&
              Math.abs(Date.now() - normalizedState.updatedAtMs) <= 1500)
            this.observeTarget(normalizedState.currentTrack?.id, normalizedState.positionMs);
        }
        if (entry.liveSequence === undefined && normalizedState.isActive) {
          this.updateLegacyLiveState(normalizedState, wasActive ? previous : undefined);
        }

        const broadcast: WsStateUpdateMessage = {
          type: 'state_update',
          state: this.projectLiveState(normalizedState),
        };
        this.wsServer?.broadcastJson(broadcast, client.id);
        this.emitStatus();
        break;
      }

      case 'live_sync': {
        if (entry.liveSequence === undefined || !Number.isSafeInteger(msg.sequence) ||
            msg.sequence <= entry.liveSequence) return;
        entry.liveSequence = msg.sequence;
        this.liveSync.update(deviceId, msg.patch);
        break;
      }

      case 'command': {
        this.routeCommand(msg, client);
        break;
      }

      case 'transfer_request':
      case 'handoff_to_device': {
        this.handleTransferRequest(msg, client);
        break;
      }
    }
  }

  public updateDesktopLiveSync(patch: LivePlaybackPatch): void {
    this.liveSync.update(this.config.deviceId, patch);
  }

  public isDesktopActive(): boolean {
    return this.activeDeviceId === this.config.deviceId;
  }

  private updateLegacyLiveState(state: PlaybackState, previous?: PlaybackState): void {
    const patch: LivePlaybackPatch = {};
    if (previous?.volume !== state.volume) patch.volume = state.volume;
    if (previous?.currentIndex !== state.currentIndex ||
        JSON.stringify(previous?.queue) !== JSON.stringify(state.queue)) {
      patch.queue = { tracks: state.queue, currentIndex: state.currentIndex };
    }
    this.liveSync.update(state.deviceId, patch);
  }

  private deliverLiveSync(update: WsLiveSyncUpdateMessage): void {
    const active = this.activeDeviceId && this.getStateForDevice(this.activeDeviceId);
    const legacy: WsStateUpdateMessage | undefined = active && (update.patch.queue || update.patch.volume !== undefined)
      ? { type: 'state_update', state: this.projectLiveState(active) } : undefined;
    for (const entry of this.connectedClients.values()) {
      if (entry.deviceId === update.originPeerId || !this.isClientConnected(entry)) continue;
      if (entry.liveSequence !== undefined) {
        entry.client.sendJson(update);
      } else {
        if (legacy) entry.client.sendJson(legacy);
        if (entry.deviceId === this.activeDeviceId && update.patch.volume !== undefined) {
          this.sendCommandFromDesktop(entry.deviceId, 'set_volume', update.patch.volume);
        }
      }
    }
    if (update.originPeerId !== this.config.deviceId) this.hooks.onLiveSync?.(update);
  }

  private projectLiveState(state: PlaybackState): PlaybackState {
    if (!state.isActive) return state;
    const { queue, volume } = this.liveSync.snapshot().patch;
    return {
      ...state,
      queue: queue?.tracks ?? state.queue,
      currentIndex: queue?.currentIndex ?? state.currentIndex,
      volume: volume ?? state.volume,
    };
  }

  private switchActiveDevice(newActiveDeviceId: string, transferIdPrefix = 'auto') {
    if (this.pendingTransfer && newActiveDeviceId !== this.pendingTransfer.source) this.rollback('Source changed', 'SOURCE_CHANGED');
    const prevActive = this.activeDeviceId;
    if (prevActive && prevActive !== newActiveDeviceId) {
      const pauseMsg: WsPauseForHandoffMessage = {
        type: 'pause_for_handoff',
        transferId: `${transferIdPrefix}-${Date.now()}`,
        newActiveDeviceId,
      };
      this.deliverPauseForHandoff(prevActive, pauseMsg);
    }
    this.setActiveDevice(newActiveDeviceId);
  }

  private deliverPauseForHandoff(targetDeviceId: string, msg: WsPauseForHandoffMessage) {
    if (targetDeviceId === this.config.deviceId) {
      if (this.desktopState.isPlaying &&
          (!this.hooks.onPauseForHandoff || this.hooks.onPauseForHandoff(msg) === false)) return false;
      this.desktopState.isActive = false;
      this.desktopState.isPlaying = false;
      return true;
    }
    const target = this.findClientByDeviceId(targetDeviceId);
    if (!target?.client.sendJson(msg)) return false;
    const st = this.remoteStates.get(targetDeviceId);
    if (st) {
      st.isActive = false;
      st.isPlaying = false;
    }
    return true;
  }

  private routeCommand(cmd: WsCommandMessage, senderClient?: WsClient<PairedDeviceRecord>) {
    if (cmd.targetDeviceId === this.config.deviceId) {
      this.hooks.onRemoteCommand?.(cmd);
      return;
    }
    const target = this.findClientByDeviceId(cmd.targetDeviceId);
    if (!target || target.client.sendJson(cmd) === false) {
      if (target) {
        this.handleWsDisconnect(target.client);
      }
      const err: WsErrorMessage = {
        type: 'error',
        code: 'DEVICE_OFFLINE',
        message: 'Target device is offline',
        refId: cmd.commandId,
      };
      senderClient?.sendJson(err);
      return;
    }
  }

  private pendingTransfer?: {
    id: string;
    source: string;
    target?: WsClient<PairedDeviceRecord>;
    peer?: WsClient<PairedDeviceRecord>;
    frame: WsHandoffMessage;
    ready?: boolean;
    dispatched?: boolean;
    startTimer?: NodeJS.Timeout;
    requester?: WsClient<PairedDeviceRecord>;
    snapshot: PlaybackState;
    deadline: number;
    startAuthorized?: boolean;
    started?: boolean;
    evidence?: { trackId: string; positionMs: number; at: number };
    legacy?: boolean;
    observer?: WsClient<PairedDeviceRecord>;
    sourceTrackId: string;
    timer: NodeJS.Timeout;
    finish?: (result: { ok: boolean; error?: string }) => void;
  };
  private readonly recentTransfers = new Set<string>();
  private readonly revokedUntil = new Map<string, number>();

  private canClaim(device: string) {
    return this.pendingTransfer?.frame.targetDeviceId !== device && (this.revokedUntil.get(device) ?? 0) <= Date.now();
  }

  private cancelForDevice(device: string) {
    const tx = this.pendingTransfer;
    if (tx && (tx.source === device || tx.frame.targetDeviceId === device ||
        tx.observer?.auth.deviceId === device)) this.rollback('Device disconnected', 'DISCONNECTED');
  }

  private checkSource(device: string, state: Pick<PlaybackState,
    'isPlaying' | 'currentTrack' | 'updatedAtMs' | 'positionMs'>) {
    const tx = this.pendingTransfer;
    if (tx?.source !== device) return;
    const expected = computeHandoffStartPositionSec(tx.snapshot, state.updatedAtMs) * 1000;
    if (tx.sourceTrackId !== state.currentTrack?.id || tx.snapshot.isPlaying !== state.isPlaying ||
        Math.abs(state.positionMs - expected) > 1500)
      this.rollback('Source playback changed', 'SOURCE_CHANGED');
  }

  private report(tx: NonNullable<ConnectServer['pendingTransfer']>,
    phase: WsHandoffStatusMessage['phase'], reason?: string) {
    return tx.observer?.sendJson({ type: 'handoff_status', transferId: tx.id, phase,
      fromDeviceId: tx.source, targetDeviceId: tx.frame.targetDeviceId, trackId: tx.sourceTrackId, reason }) !== false;
  }

  private rollback(message: string, reason = 'TRANSFER_FAILED') {
    const tx = this.pendingTransfer;
    if (!tx) return;
    this.pendingTransfer = undefined;
    clearTimeout(tx.timer);
    // Source never stopped. Seeking it back would discard progress or undo a user pause.
    this.revokedUntil.set(tx.frame.targetDeviceId, Math.max(tx.deadline, Date.now() + 1000));
    clearTimeout(tx.startTimer);
    const rollback = { ...tx.frame, phase: 'rollback', snapshot: undefined };
    const error = '[' + reason + '] ' + message;
    console.warn('Connect rollback', { transferId: tx.id, reason, message });
    this.report(tx, 'rollback', reason);
    if (tx.legacy) tx.target?.sendJson({ type: 'pause_for_handoff', transferId: tx.id, newActiveDeviceId: tx.source });
    else tx.target?.sendJson(rollback);
    if (!tx.observer && tx.requester !== tx.target) tx.requester?.sendJson(rollback);
    if (tx.dispatched) this.hooks.onPauseForHandoff?.({
      type: 'pause_for_handoff', transferId: tx.id, newActiveDeviceId: tx.source, rollback: true,
    });
    tx.requester?.sendJson({ type: 'error', code: 'TRANSFER_FAILED', refId: tx.id, message: error });
    tx.finish?.({ ok: false, error });
    this.hooks.onHandoffFailure?.(error);
  }

  private beginLease(frame: WsHandoffMessage, snapshot: PlaybackState,
    requester?: WsClient<PairedDeviceRecord>, target?: WsClient<PairedDeviceRecord>, external = false,
    legacy = false, observer?: WsClient<PairedDeviceRecord>) {
    this.recentTransfers.add(frame.transferId);
    if (this.recentTransfers.size > 512) this.recentTransfers.delete(this.recentTransfers.values().next().value!);
    this.pendingTransfer = {
      legacy, observer, sourceTrackId: snapshot.currentTrack!.id,
      id: frame.transferId, source: frame.fromDeviceId, frame, snapshot, requester, target,
      peer: external ? requester : undefined, deadline: frame.expiresAtMs,
      timer: setTimeout(() => this.rollback('Handoff expired', 'TIMEOUT'), frame.expiresAtMs - Date.now()),
    };
    const tx = this.pendingTransfer;
    if (!this.report(tx, 'prepare')) this.rollback('Controller disconnected', 'DISCONNECTED');
    else if (legacy) {
      tx.startAuthorized = true;
      if (!target?.sendJson({ type: 'assume_playback', transferId: tx.id, sourceDeviceId: tx.source,
        snapshot, playImmediately: true })) {
        this.rollback('Target offline', 'DEVICE_OFFLINE');
        if (target) this.handleWsDisconnect(target);
      }
    } else if (!target) void this.prepareDesktop().catch(() => {
      if (this.pendingTransfer?.frame === frame) this.rollback('Invalid playback snapshot');
    });
    else if (!target.sendJson(frame)) this.rollback('Prepare failed', 'DEVICE_OFFLINE');
    return !!this.pendingTransfer;
  }

  private async prepareDesktop() {
    const tx = this.pendingTransfer!;
    const { frame, snapshot } = tx;
    let track = snapshot.currentTrack!;
    if (track.source === 'local') {
      if (typeof frame.contentHash !== 'string' || !/^[a-f0-9]{64}$/i.test(frame.contentHash))
        return this.rollback('Invalid content hash', 'LOCAL_TRACK_UNSUPPORTED');
      const copy = await this.hooks.localCopy?.(track, frame.contentHash).catch(() => undefined);
      if (tx !== this.pendingTransfer) return;
      if (!copy || copy.hash !== frame.contentHash.toLowerCase()) return this.rollback('Local copy mismatch', 'LOCAL_TRACK_UNSUPPORTED');
      track = { ...track, id: copy.id };
    }
    const validIndex = snapshot.queue[snapshot.currentIndex]?.id === snapshot.currentTrack?.id;
    const queue = validIndex ? [...snapshot.queue] : [track];
    const currentIndex = validIndex ? snapshot.currentIndex : 0;
    queue[currentIndex] = track;
    tx.snapshot = { ...snapshot, currentTrack: track, queue, currentIndex };
    if (!this.hooks.onAssumePlayback || Date.now() >= frame.startAtMs) return this.rollback('Desktop unavailable');
    tx.ready = true;
    if (tx.peer) {
      if (!tx.peer.sendJson({ ...frame, phase: 'ready', snapshot: undefined })) this.rollback('Ready failed');
    } else this.commitDesktop();
  }

  private commitDesktop() {
    const tx = this.pendingTransfer!;
    if (!tx.ready || tx.startAuthorized) return;
    if (Date.now() >= tx.frame.startAtMs) return this.rollback('Late commit');
    tx.startAuthorized = true;
    tx.startTimer = setTimeout(() => {
      if (this.pendingTransfer !== tx) return;
      if (Date.now() >= tx.deadline) return this.rollback('Late start');
      tx.dispatched = true;
      this.hooks.onAssumePlayback?.({ type: 'assume_playback', transferId: tx.id,
        sourceDeviceId: tx.source, snapshot: tx.snapshot, playImmediately: true });
    }, tx.frame.startAtMs - Date.now());
  }

  private receiveHandoff(client: WsClient<PairedDeviceRecord>, msg: WsHandoffMessage) {
    const tx = this.pendingTransfer;
    const now = Date.now();
    if (msg.phase === 'prepare') {
      if (msg.fromDeviceId !== client.auth.deviceId || msg.targetDeviceId !== this.config.deviceId ||
          typeof msg.transferId !== 'string' || !msg.transferId.trim() || tx?.id === msg.transferId) return;
      const snapshot = msg.snapshot;
      if (tx || this.desktopState.isPlaying || this.activeDeviceId !== msg.fromDeviceId || this.recentTransfers.has(msg.transferId) ||
          typeof snapshot?.currentTrack?.id !== 'string' || !snapshot.currentTrack.id.trim() || !Array.isArray(snapshot.queue) ||
          !Number.isSafeInteger(msg.startAtMs) || !Number.isSafeInteger(msg.expiresAtMs) ||
          now >= msg.startAtMs || msg.startAtMs >= msg.expiresAtMs || msg.expiresAtMs - now > MAX_LEASE_MS) {
        client.sendJson({ ...msg, phase: 'rollback', snapshot: undefined });
        return;
      }
      this.beginLease(msg, snapshot, client, undefined, true);
      return;
    }
    if (!tx || (tx.target !== client && tx.peer !== client) || tx.id !== msg.transferId ||
        tx.source !== msg.fromDeviceId || tx.frame.targetDeviceId !== msg.targetDeviceId ||
        tx.frame.startAtMs !== msg.startAtMs || tx.deadline !== msg.expiresAtMs) return;
    if (now >= tx.deadline) return this.rollback('Handoff expired', 'TIMEOUT');
    if (msg.phase === 'rollback') return this.rollback('Target rejected playback', 'TARGET_REJECTED');
    if (tx.peer) {
      if (msg.phase === 'commit') this.commitDesktop();
      return;
    }
    if (msg.phase === 'ready' && !tx.startAuthorized) {
      if (now >= msg.startAtMs || (tx.frame.contentHash && tx.frame.contentHash !== msg.contentHash))
        return this.rollback('Late or mismatched ready');
      tx.startAuthorized = true;
      if (!client.sendJson({ ...tx.frame, phase: 'commit', snapshot: undefined })) this.rollback('Commit failed');
    } else if (msg.phase === 'started' && tx.startAuthorized && now >= msg.startAtMs && !tx.started) {
      tx.started = true;
      if (msg.trackId !== undefined || msg.positionMs !== undefined)
        this.observeTarget(msg.trackId, msg.positionMs);
      else if (tx.evidence) this.completeLease();
    }
  }

  public desktopHandoffProgress(id: string, trackId: string, positionMs: number | null) {
    const tx = this.pendingTransfer;
    if (!tx?.dispatched || tx.id !== id || trackId !== tx.snapshot.currentTrack?.id) return;
    if (positionMs === null) return this.rollback('Desktop could not load track', 'LOAD_FAILED');
    this.observeTarget(trackId, positionMs);
  }

  private observeTarget(trackId?: string, positionMs?: number) {
    const tx = this.pendingTransfer!;
    const at = Date.now();
    const expected = computeHandoffStartPositionSec(tx.snapshot, at) * 1000;
    if (!Number.isFinite(expected) || !tx.startAuthorized || at < tx.frame.startAtMs || !trackId ||
        trackId !== tx.snapshot.currentTrack?.id || typeof positionMs !== 'number' ||
        !Number.isFinite(positionMs) || positionMs < 0 ||
        Math.abs(positionMs - expected) > 1500) return;
    tx.evidence = { trackId, positionMs, at };
    if (tx.started || tx.dispatched || tx.legacy) this.completeLease();
  }

  private completeLease() {
    const tx = this.pendingTransfer!;
    if (!tx.evidence || Date.now() - tx.evidence.at > 1500) return;
    if (Date.now() >= tx.deadline) return this.rollback('Handoff expired', 'TIMEOUT');
    const started = { ...tx.frame, phase: 'started', snapshot: undefined,
      trackId: tx.evidence.trackId, positionMs: tx.evidence.positionMs };
    const peer = tx.target ?? tx.peer;
    const target = tx.frame.targetDeviceId;
    if (!this.report(tx, 'target_ack') || (!tx.legacy && peer && !peer.sendJson(started)) ||
        !this.report(tx, 'commit_pause_source')) return this.rollback('Confirmation failed', 'DISCONNECTED');
    if (!this.deliverPauseForHandoff(tx.source, { type: 'pause_for_handoff', transferId: tx.id, newActiveDeviceId: target }))
      return this.rollback('Source unavailable', 'SOURCE_OFFLINE');
    clearTimeout(tx.timer);
    this.pendingTransfer = undefined;
    this.revokedUntil.delete(target);
    this.revokedUntil.set(tx.source, Date.now() + 1500);
    this.setActiveDevice(target);
    this.report(tx, 'committed');
    this.broadcastDevicesUpdate();
    this.emitStatus();
    if (!tx.observer && tx.requester !== peer) tx.requester?.sendJson(started);
    tx.finish?.({ ok: true });
  }

  private desktopHash?: { id: string; hash?: string; pending?: Promise<void> };

  public handleTransferRequest(
    req: WsTransferRequestMessage,
    senderClient?: WsClient<PairedDeviceRecord>
  ): { ok: boolean; error?: string } {
    const fail = (code: WsErrorMessage['code'], message: string) => {
      const err: WsErrorMessage = {
        type: 'error',
        code,
        message,
        refId: req.transferId,
      };
      console.warn('Connect rejected', { transferId: req.transferId, code, message });
      senderClient?.sendJson(err);
      return { ok: false, error: '[' + code + '] ' + message };
    };
    if (this.pendingTransfer?.id === req.transferId && this.pendingTransfer?.requester === senderClient &&
        senderClient) return { ok: true };
    if (typeof req.transferId !== 'string' || !req.transferId.trim() || this.recentTransfers.has(req.transferId) || this.pendingTransfer)
      return fail('TRANSFER_FAILED', 'Duplicate or concurrent transfer');
    const toDesktop = req.targetDeviceId === this.config.deviceId;
    const target = toDesktop ? undefined : this.findClientByDeviceId(req.targetDeviceId);
    if (!toDesktop && !target) {
      return fail('DEVICE_OFFLINE', 'Target device is offline');
    }

    const oldActive = this.activeDeviceId ?? this.config.deviceId;
    if (oldActive === req.targetDeviceId || this.getStateForDevice(req.targetDeviceId)?.isPlaying)
      return fail('TRANSFER_FAILED', 'Target already active or playing');
    if (oldActive !== this.config.deviceId && !this.findClientByDeviceId(oldActive))
      return fail('DEVICE_OFFLINE', 'Source device is offline');
    if (!req.playImmediately) return fail('TRANSFER_FAILED', 'Playback confirmation required');
    const auth = senderClient?.auth;
    const sourceState = auth?.deviceId === oldActive && req.snapshot?.currentTrack
      ? { ...req.snapshot, deviceId: auth.deviceId, deviceName: auth.deviceName, platform: auth.platform }
      : this.getStateForDevice(oldActive);
    if (!sourceState?.currentTrack || !Array.isArray(sourceState.queue)) {
      return fail('TRANSFER_FAILED', 'No active track to transfer');
    }
    if (req.atomicHandoff && (req.expectedSourceDeviceId !== oldActive || req.expectedTrackId !== sourceState.currentTrack.id))
      return fail('TRANSFER_FAILED', 'Source changed');
    const transactional = toDesktop || target?.transactional;
    const contentHash = sourceState.currentTrack.source === 'local'
      ? oldActive === this.config.deviceId ? this.desktopHash?.hash : auth?.deviceId === oldActive ? req.contentHash : undefined
      : undefined;
    if (sourceState.currentTrack.source === 'local' &&
        (!transactional || !/^[a-f0-9]{64}$/i.test(contentHash ?? ''))) {
      return fail('LOCAL_TRACK_UNSUPPORTED', 'Local files cannot be transferred across devices');
    }

    if (senderClient && auth?.deviceId === oldActive && req.snapshot?.currentTrack &&
        this.connectedClients.get(senderClient.id)?.liveSequence === undefined) {
      this.updateLegacyLiveState(sourceState, this.remoteStates.get(oldActive));
    }
    this.liveSync.flush();
    const snapshot = this.projectLiveState({ ...sourceState, isActive: true });
    const now = Date.now();
    const ok = this.beginLease({
      type: 'handoff', phase: 'prepare', transferId: req.transferId, fromDeviceId: oldActive,
      targetDeviceId: req.targetDeviceId, startAtMs: now + (transactional ? 1500 : 0), expiresAtMs: now + 8000,
      snapshot, contentHash,
    }, snapshot, senderClient, target?.client, false, !transactional, req.atomicHandoff ? senderClient : undefined);
    return ok ? { ok } : { ok, error: 'Prepare failed' };
  }

  public updateDesktopState(partial: Omit<PlaybackState, 'deviceId' | 'deviceName' | 'platform' | 'isActive'>) {
    this.checkSource(this.config.deviceId, partial);
    const track = partial.currentTrack;
    if (track?.source !== 'local') this.desktopHash = undefined;
    else if (this.desktopHash?.id !== track.id) {
      const entry: NonNullable<ConnectServer['desktopHash']> = { id: track.id };
      this.desktopHash = entry;
      entry.pending = this.hooks.localCopy?.(track).then(copy => { entry.hash = copy?.hash; }).catch(() => {});
    }

    this.liveSync.seed(this.config.deviceId, {
      queue: { tracks: partial.queue, currentIndex: partial.currentIndex }, volume: partial.volume,
    });
    const wasPlaying = this.desktopState.isPlaying;
    const isNowActive =
      this.canClaim(this.config.deviceId) && partial.isPlaying && !wasPlaying && this.activeDeviceId !== this.config.deviceId;

    if (isNowActive) {
      this.switchActiveDevice(this.config.deviceId, 'desktop-play');
      this.broadcastDevicesUpdate();
    }

    this.desktopState = {
      ...partial,
      deviceId: this.config.deviceId,
      deviceName: this.config.deviceName,
      platform: 'desktop',
      isActive: this.activeDeviceId === this.config.deviceId,
    };

    const msg: WsStateUpdateMessage = {
      type: 'state_update',
      state: this.projectLiveState(this.desktopState),
    };
    this.wsServer?.broadcastJson(msg);
    this.emitStatus();
  }

  public sendCommandFromDesktop(
    targetDeviceId: string,
    action: WsCommandMessage['action'],
    value?: WsCommandMessage['value'],
    track?: WsCommandMessage['track']
  ): { ok: boolean; error?: string } {
    const cmd: WsCommandMessage = {
      type: 'command',
      commandId: crypto.randomUUID(),
      fromDeviceId: this.config.deviceId,
      targetDeviceId,
      action,
      value,
      track,
    };
    const target = this.findClientByDeviceId(targetDeviceId);
    if (!target || target.client.sendJson(cmd) === false) {
      if (target) {
        this.handleWsDisconnect(target.client);
      }
      return { ok: false, error: 'DEVICE_OFFLINE' };
    }
    return { ok: true };
  }

  public async awaitDesktopTransfer(target: string, playImmediately: boolean) {
    const hash = this.desktopHash;
    if (hash?.pending && this.activeDeviceId === this.config.deviceId) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const ready = await Promise.race([
          hash.pending.then(() => true),
          new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 1500); }),
        ]);
        if (!ready) return { ok: false, error: '[TIMEOUT] Local track verification timed out' };
        if (hash !== this.desktopHash || this.activeDeviceId !== this.config.deviceId)
          return { ok: false, error: '[SOURCE_CHANGED] Source playback changed' };
      } finally {
        clearTimeout(timer);
      }
    }
    const result = this.transferFromDesktop(target, playImmediately);
    const tx = this.pendingTransfer;
    if (!result.ok || !tx) return result;
    return new Promise<typeof result>(resolve => { tx.finish = resolve; });
  }

  public transferFromDesktop(targetDeviceId: string, playImmediately = true): { ok: boolean; error?: string } {
    const req: WsTransferRequestMessage = {
      type: 'transfer_request',
      transferId: crypto.randomUUID(),
      fromDeviceId: this.config.deviceId,
      targetDeviceId,
      playImmediately,
    };
    return this.handleTransferRequest(req);
  }

  public sendStatsSyncHint() {
    const hint: WsStatsSyncHintMessage = { type: 'stats_sync_hint' };
    this.wsServer?.broadcastJson(hint);
  }

  public regeneratePin(): string {
    this.config.pairingPin = this.generatePin();
    this.saveConfig();
    this.emitStatus();
    return this.config.pairingPin;
  }

  public async updateSettings(patch: {
    enabled?: boolean;
    deviceName?: string;
    port?: number;
    autoTrustLocalNetwork?: boolean;
  }): Promise<ConnectServerStatus> {
    let needsRestart = false;

    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      this.config.deviceName = patch.deviceName.trim();
      this.desktopState.deviceName = this.config.deviceName;
      needsRestart = true;
    }
    if (typeof patch.port === 'number' && patch.port >= 1024 && patch.port <= 65535) {
      if (this.config.port !== patch.port) {
        this.config.port = patch.port;
        needsRestart = true;
      }
    }
    if (typeof patch.autoTrustLocalNetwork === 'boolean') {
      this.config.autoTrustLocalNetwork = patch.autoTrustLocalNetwork;
    }
    if (typeof patch.enabled === 'boolean') {
      if (this.config.enabled !== patch.enabled) {
        this.config.enabled = patch.enabled;
        needsRestart = true;
      }
    }

    this.saveConfig();

    if (needsRestart) {
      this.stop();
      if (this.config.enabled) {
        await this.start();
      }
    } else {
      this.emitStatus();
    }

    return this.getStatus();
  }

  public getCapabilities(): ConnectCapabilities {
    return {
      audioHandoff: true,
      queueCrdt: this.queueCrdt !== null,
      cacheTransfer: true,
      noiseTransport: false,
      spake2Pairing: false,
      // Keep aliases consumed by earlier desktop builds.
      crdtQueue: this.queueCrdt !== null,
      noisePairing: this.noiseKeypair !== null,
      clipSync: true,
      scheduledHandoff: this.clockSync !== null,
      cacheServe: true,
      liveSync: true,
      atomicHandoff: true,
      transactionalHandoff: true,
    };
  }

  public async refreshTailscaleIps(): Promise<string[]> {
    this.cachedTailscaleIps = await discoverTailscaleIps();
    return this.cachedTailscaleIps;
  }

  public getRankedEndpoints(): ConnectEndpoint[] {
    const port = this.config.port;
    const raw: ConnectEndpoint[] = [
      {
        url: `http://127.0.0.1:${port}`,
        host: '127.0.0.1',
        port,
        kind: 'usb_adb',
        iface: 'lo',
        priority: 0,
        latencyMs: null,
      },
    ];
    const seenHosts = new Set<string>(['127.0.0.1']);

    for (const entry of getLocalAddresses()) {
      if (seenHosts.has(entry.address)) continue;
      seenHosts.add(entry.address);
      raw.push({
        url: `http://${entry.address}:${port}`,
        host: entry.address,
        port,
        kind: entry.isTailscale ? 'tailscale' : 'lan',
        iface: entry.iface,
        priority: entry.isTailscale ? 2 : 1,
        latencyMs: null,
      });
    }

    for (const tsIp of this.cachedTailscaleIps) {
      if (seenHosts.has(tsIp)) continue;
      seenHosts.add(tsIp);
      raw.push({
        url: `http://${tsIp}:${port}`,
        host: tsIp,
        port,
        kind: 'tailscale',
        iface: 'tailscale0',
        priority: 2,
        latencyMs: null,
      });
    }

    return rankConnectEndpointsNative(raw);
  }

  public recordClockPong(clientSentAtMs: number, serverTimeMs: number, clientRecvAtMs: number): number | null {
    return this.clockSync ? this.clockSync.recordWsPong(clientSentAtMs, serverTimeMs, clientRecvAtMs) : null;
  }

  public getClockOffsetMs(): number {
    const rawOffset = this.clockSync ? this.clockSync.estimatedOffsetMs() : 0;
    return Number.isFinite(rawOffset) ? rawOffset : 0;
  }

  public scheduleHandoff(nowLocalMs = Date.now(), minLeadMs = 150): Record<string, unknown> | null {
    if (!this.clockSync) return null;
    try {
      return JSON.parse(this.clockSync.scheduleHandoffJson(nowLocalMs, minLeadMs)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  public getCrdtQueueJson(): string | null {
    return this.queueCrdt ? this.queueCrdt.materializeJson() : null;
  }

  public applyLocalQueueOp(
    op:
      | { type: 'insert'; itemId: string; afterItemId?: string | null; trackJson: string }
      | { type: 'move'; itemId: string; afterItemId?: string | null }
      | { type: 'remove'; itemId: string },
  ): string | null {
    if (!this.queueCrdt) return null;
    let opJson: string;
    if (op.type === 'insert') {
      opJson = this.queueCrdt.localInsert(op.itemId, op.afterItemId ?? null, op.trackJson);
    } else if (op.type === 'move') {
      opJson = this.queueCrdt.localMove(op.itemId, op.afterItemId ?? null);
    } else {
      opJson = this.queueCrdt.localRemove(op.itemId);
    }
    const msg: WsQueueOpMessage = {
      type: 'queue_op',
      deviceId: this.config.deviceId,
      opJson,
      materializedQueueJson: this.queueCrdt.materializeJson(),
    };
    this.wsServer?.broadcastJson(msg);
    return opJson;
  }

  public unpairDevice(deviceId: string) {
    this.clearReconnectTimer(deviceId);
    this.remoteStates.delete(deviceId);
    this.config.pairedDevices = this.config.pairedDevices.filter((d) => d.deviceId !== deviceId);
    for (const [cid, conn] of this.connectedClients.entries()) {
      if (conn.deviceId === deviceId) {
        this.connectedClients.delete(cid);
        conn.client.close(4001, 'Unpaired');
      }
    }
    if (this.activeDeviceId === deviceId) {
      this.setActiveDevice(this.config.deviceId);
    }
    this.saveConfig();
    this.broadcastDevicesUpdate();
    this.emitStatus();
  }

  public getStatus(): ConnectServerStatus {
    return {
      enabled: this.config.enabled,
      running: this.running,
      deviceId: this.config.deviceId,
      deviceName: this.config.deviceName,
      port: this.config.port,
      pairingPin: this.config.pairingPin,
      autoTrustLocalNetwork: this.config.autoTrustLocalNetwork,
      addresses: getLocalAddresses(),
      pairedDevices: this.config.pairedDevices.map(({ deviceId, deviceName, platform, pairedAtMs }) => ({
        deviceId,
        deviceName,
        platform,
        pairedAtMs,
      })),
      devices: this.getDevicesList(),
      activeDeviceId: this.activeDeviceId,
      states: this.getAllStatesRecord(),
      error: this.lastError,
    };
  }

  private getDevicesList(): ConnectDeviceInfo[] {
    const list: ConnectDeviceInfo[] = [
      {
        deviceId: this.config.deviceId,
        deviceName: this.config.deviceName,
        platform: 'desktop',
        isOnline: true,
        isActive: this.activeDeviceId === this.config.deviceId,
        lastSeenAtMs: Date.now(),
      },
    ];

    const seen = new Set<string>([this.config.deviceId]);
    for (const conn of this.connectedClients.values()) {
      if (!this.isClientConnected(conn)) continue;
      if (seen.has(conn.deviceId)) continue;
      seen.add(conn.deviceId);
      list.push({
        deviceId: conn.deviceId,
        deviceName: conn.deviceName,
        platform: conn.platform,
        isOnline: true,
        isActive: this.activeDeviceId === conn.deviceId,
        lastSeenAtMs: conn.lastSeenAtMs,
      });
    }

    for (const paired of this.config.pairedDevices) {
      if (seen.has(paired.deviceId)) continue;
      // Hide legacy duplicates even if both peers were online before one disconnected.
      if (list.some((dev) => dev.isOnline && dev.deviceId !== this.config.deviceId &&
          dev.deviceName === paired.deviceName && dev.platform === paired.platform)) continue;
      list.push({
        deviceId: paired.deviceId,
        deviceName: paired.deviceName,
        platform: paired.platform,
        isOnline: false,
        isActive: this.activeDeviceId === paired.deviceId,
        lastSeenAtMs: paired.lastSeenAtMs ?? paired.pairedAtMs,
      });
    }

    return list;
  }

  private getAllStatesRecord(): Record<string, PlaybackState> {
    const record: Record<string, PlaybackState> = {
      [this.config.deviceId]: this.projectLiveState(this.desktopState),
    };
    for (const [devId, st] of this.remoteStates.entries()) {
      record[devId] = this.projectLiveState(st);
    }
    return record;
  }

  private getStateForDevice(deviceId: string): PlaybackState | undefined {
    if (deviceId === this.config.deviceId) return this.desktopState;
    return this.remoteStates.get(deviceId);
  }

  private findClientByDeviceId(deviceId: string) {
    for (const entry of Array.from(this.connectedClients.values())) {
      if (entry.deviceId !== deviceId) continue;
      if (!this.isClientConnected(entry)) {
        this.handleWsDisconnect(entry.client);
        continue;
      }
      return entry;
    }
    return undefined;
  }

  private broadcastDevicesUpdate() {
    const msg: WsDevicesUpdateMessage = {
      type: 'devices_update',
      activeDeviceId: this.activeDeviceId,
      devices: this.getDevicesList(),
    };
    this.wsServer?.broadcastJson(msg);
  }

  private emitStatus() {
    this.hooks.onStatusChange?.(this.getStatus());
    this.hooks.onRemotePlaybackState?.(this.remoteStates, this.desktopState);
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown) {
    const json = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(json, 'utf8'),
    });
    res.end(json);
  }

  private readJsonBody<T>(req: http.IncomingMessage): Promise<T | null> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_HTTP_BODY_BYTES) {
          resolve(null);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? (JSON.parse(text) as T) : null);
        } catch {
          resolve(null);
        }
      });
      req.on('error', () => resolve(null));
    });
  }
}

export function ipv4ToBroadcast(address: string, netmask: string): string | null {
  const ipParts = address.split('.').map(Number);
  const maskParts = netmask.split('.').map(Number);
  if (
    ipParts.length !== 4 ||
    maskParts.length !== 4 ||
    ipParts.some((n) => Number.isNaN(n) || n < 0 || n > 255) ||
    maskParts.some((n) => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  const ipInt = ((ipParts[0] << 24) | (ipParts[1] << 16) | (ipParts[2] << 8) | ipParts[3]) >>> 0;
  const maskInt = ((maskParts[0] << 24) | (maskParts[1] << 16) | (maskParts[2] << 8) | maskParts[3]) >>> 0;
  const bcastInt = (ipInt | (~maskInt >>> 0)) >>> 0;
  return [
    (bcastInt >>> 24) & 255,
    (bcastInt >>> 16) & 255,
    (bcastInt >>> 8) & 255,
    bcastInt & 255,
  ].join('.');
}

export function getBroadcastAddresses(): string[] {
  const targets = new Set<string>(['255.255.255.255']);
  const ifaces = os.networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.netmask) {
        const bcast = ipv4ToBroadcast(addr.address, addr.netmask);
        if (bcast) targets.add(bcast);
      }
    }
  }
  return Array.from(targets);
}

const EXCLUDED_VIRTUAL_OR_VPN_IFACE_RE =
  /^(docker|br-|veth|virbr|tun|tap|wg|utun|tailscale|windscribe|nordlynx|proton|zt|vmnet|vboxnet|cni|flannel|kube)/;
const PHYSICAL_LAN_IFACE_RE = /^(wlan|wlp|eth|enp|eno|ens|em|en\d)/;

function isRfc1918Ipv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  const [a, b] = parts;
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isExcludedVirtualOrVpnIface(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    EXCLUDED_VIRTUAL_OR_VPN_IFACE_RE.test(lower) ||
    lower.includes('tailscale') ||
    lower.includes('windscribe')
  );
}

function isPhysicalLanIface(name: string): boolean {
  const lower = name.toLowerCase();
  return PHYSICAL_LAN_IFACE_RE.test(lower) && !isExcludedVirtualOrVpnIface(lower);
}

function getAddressPriority(iface: string, ip: string): number {
  const rfc1918 = isRfc1918Ipv4(ip);
  const excluded = isExcludedVirtualOrVpnIface(iface);
  const physical = isPhysicalLanIface(iface);

  if (rfc1918 && physical) return 0; // Priority 1: physical Wi-Fi/Ethernet RFC1918 LAN
  if (rfc1918 && !excluded) return 1; // Priority 2: other non-virtual RFC1918
  if (rfc1918) return 2; // RFC1918 on virtual/VPN/container interface
  if (isTailscaleIp(ip) || excluded) return 3; // Priority 3: CGNAT / Tailscale / VPN fallback
  return 4;
}

export function getLocalAddresses(
  ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): Array<{
  iface: string;
  address: string;
  isTailscale: boolean;
}> {
  const ranked: Array<{
    iface: string;
    address: string;
    isTailscale: boolean;
    priority: number;
  }> = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const isTailscale =
        isTailscaleIp(addr.address) || name.toLowerCase().includes('tailscale');
      ranked.push({
        iface: name,
        address: addr.address,
        isTailscale,
        priority: getAddressPriority(name, addr.address),
      });
    }
  }

  return ranked
    .sort((a, b) => a.priority - b.priority)
    .map(({ iface, address, isTailscale }) => ({ iface, address, isTailscale }));
}

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  // 100.64.0.0/10 -> 100.64.0.0 .. 100.127.255.255
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

export function isLocalOrTailscaleIp(rawAddress: string | undefined): boolean {
  if (!rawAddress) return false;
  const ip = rawAddress.startsWith('::ffff:') ? rawAddress.slice(7) : rawAddress;
  if (ip === '::1' || ip === 'localhost') return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  const [a, b] = parts;
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (Tailscale CGNAT)
  return false;
}

export function discoverTailscaleIps(timeoutMs = 1500): Promise<string[]> {
  return new Promise((resolve) => {
    execFile('tailscale', ['status', '--json'], { timeout: timeoutMs }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as { Self?: { TailscaleIPs?: unknown } };
        const ips = Array.isArray(parsed?.Self?.TailscaleIPs)
          ? parsed.Self!.TailscaleIPs.filter(
              (ip): ip is string => typeof ip === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(ip),
            )
          : [];
        resolve(ips);
      } catch {
        resolve([]);
      }
    });
  });
}

export function probePeerCacheTrack(
  endpointUrl: string,
  atid: string,
  authToken: string,
  timeoutMs = 2000,
): Promise<{ available: boolean; url: string; contentLength?: number }> {
  const base = endpointUrl.replace(/\/+$/, '');
  const targetUrl = `${base}/api/connect/v2/cache/${encodeURIComponent(atid)}`;
  return new Promise((resolve) => {
    try {
      const req = http.request(
        targetUrl,
        {
          method: 'HEAD',
          headers: { Authorization: `Bearer ${authToken}` },
          timeout: timeoutMs,
        },
        (res) => {
          res.resume();
          const lenRaw = res.headers['content-length'];
          const contentLength =
            typeof lenRaw === 'string' ? Number.parseInt(lenRaw, 10) : undefined;
          resolve({
            available: res.statusCode === 200 || res.statusCode === 206,
            url: targetUrl,
            contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ available: false, url: targetUrl });
      });
      req.on('error', () => {
        resolve({ available: false, url: targetUrl });
      });
      req.end();
    } catch {
      resolve({ available: false, url: targetUrl });
    }
  });
}
