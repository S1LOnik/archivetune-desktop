/**
 * connectServer.ts — ArchiveTune Connect Hub (HTTP + RFC 6455 WebSocket + mDNS + UDP Beacon)
 *
 * Runs on 0.0.0.0:27481 (configurable), zero external npm dependencies.
 * Implements pairing, token auth, live PlaybackState sync, 1-click handoff,
 * remote control routing, and /api/connect/stats/sync.
 */

import http from 'http';
import dgram from 'dgram';
import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn, ChildProcess } from 'child_process';
import { ZeroDepWsServer, WsClient } from './wsServer';
import { StatsStore } from './statsStore';
import type {
  ConnectDeviceInfo,
  ConnectInfoResponse,
  ConnectServerStatus,
  DevicePlatform,
  PairedDeviceRecord,
  PairRequest,
  PairResponse,
  PlaybackState,
  StatsSyncRequest,
  WsAssumePlaybackMessage,
  WsCommandMessage,
  WsDevicesUpdateMessage,
  WsErrorMessage,
  WsPauseForHandoffMessage,
  WsPongMessage,
  WsStateUpdateMessage,
  WsStatsSyncHintMessage,
  WsTransferRequestMessage,
  WsWelcomeMessage,
  WsWireMessage,
} from '../shared/connectProtocol';

const UDP_BEACON_PORT = 27482;
const UDP_BEACON_INTERVAL_MS = 5000;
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
  onPauseForHandoff?: (msg: WsPauseForHandoffMessage) => void;
  onAssumePlayback?: (msg: WsAssumePlaybackMessage) => void;
  onStatsUpdated?: () => void;
}

export class ConnectServer {
  private configPath: string;
  private config: ConnectConfigFile;
  private statsStore: StatsStore;
  private hooks: ConnectServerHooks;

  private httpServer: http.Server | null = null;
  private wsServer: ZeroDepWsServer<PairedDeviceRecord> | null = null;
  private udpSocket: dgram.Socket | null = null;
  private udpTimer: NodeJS.Timeout | null = null;
  private avahiProc: ChildProcess | null = null;

  private running = false;
  private lastError: string | null = null;

  private activeDeviceId: string | null = null;
  private desktopState: PlaybackState;
  private remoteStates = new Map<string, PlaybackState>();
  private connectedClients = new Map<
    string,
    {
      client: WsClient<PairedDeviceRecord>;
      deviceId: string;
      deviceName: string;
      platform: DevicePlatform;
      lastSeenAtMs: number;
    }
  >();

  constructor(userDataDir: string, statsStore: StatsStore, hooks: ConnectServerHooks = {}) {
    this.configPath = path.join(userDataDir, 'connect_config.json');
    this.statsStore = statsStore;
    this.hooks = hooks;
    this.config = this.loadOrInitConfig();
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
            port: typeof parsed.port === 'number' && parsed.port > 0 ? parsed.port : 27481,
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
      port: 27481,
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
        this.startDiscovery();
        this.emitStatus();
        resolve();
      });
    });
  }

  public stop() {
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
    this.remoteStates.clear();
    this.activeDeviceId = this.config.deviceId;
    this.desktopState.isActive = true;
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
    const pathname = (req.url ?? '/').split('?')[0];

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/api/connect/info') {
      const trusted =
        this.config.autoTrustLocalNetwork && isLocalOrTailscaleIp(req.socket.remoteAddress);
      const info: ConnectInfoResponse = {
        protocolVersion: 1,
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

      const authToken = crypto.randomBytes(32).toString('hex');
      const existingIdx = this.config.pairedDevices.findIndex(
        (d) => d.deviceId === body.deviceId
      );
      const record: PairedDeviceRecord = {
        deviceId: body.deviceId,
        deviceName: body.deviceName,
        platform: body.platform === 'desktop' ? 'desktop' : 'android',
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
      this.saveConfig();
      this.broadcastDevicesUpdate();
      this.emitStatus();

      const resp: PairResponse = {
        authToken,
        serverDeviceId: this.config.deviceId,
        serverDeviceName: this.config.deviceName,
        protocolVersion: 1,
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

    this.sendJson(res, 404, { error: 'NOT_FOUND' });
  }

  private closeStaleConnectionsForDevice(deviceId: string, exceptClientId?: string) {
    for (const [otherClientId, other] of this.connectedClients.entries()) {
      if (other.deviceId === deviceId && otherClientId !== exceptClientId) {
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
    this.connectedClients.delete(client.id);

    // If disconnected device was active, fall back activeDeviceId to desktop if no other client has same deviceId
    const stillConnected = Array.from(this.connectedClients.values()).some(
      (c) => c.deviceId === entry.deviceId
    );
    if (!stillConnected) {
      const paired = this.config.pairedDevices.find((device) => device.deviceId === entry.deviceId);
      if (paired) {
        paired.lastSeenAtMs = Date.now();
        this.saveConfig();
      }
      this.remoteStates.delete(entry.deviceId);
      if (this.activeDeviceId === entry.deviceId) {
        this.activeDeviceId = this.config.deviceId;
        this.desktopState.isActive = true;
      }
    }

    this.broadcastDevicesUpdate();
    this.emitStatus();
  }

  private handleWsMessage(client: WsClient<PairedDeviceRecord>, msg: WsWireMessage) {
    if (!msg || typeof msg.type !== 'string') return;
    const entry = this.connectedClients.get(client.id);
    if (!entry) return;
    entry.lastSeenAtMs = Date.now();
    const { deviceId, deviceName, platform } = client.auth;
    const identity = { deviceId, deviceName, platform };

    switch (msg.type) {
      case 'hello': {
        // Close any stale socket for the same deviceId
        this.closeStaleConnectionsForDevice(deviceId, client.id);

        if (msg.state) {
          if (msg.state.isPlaying && msg.state.isActive && this.activeDeviceId !== deviceId) {
            this.switchActiveDevice(deviceId, 'hello-active');
          }
          this.remoteStates.set(deviceId, {
            ...msg.state,
            ...identity,
            isActive: this.activeDeviceId === deviceId,
          });
        }

        const welcome: WsWelcomeMessage = {
          type: 'welcome',
          protocolVersion: 1,
          serverTimeMs: Date.now(),
          activeDeviceId: this.activeDeviceId,
          devices: this.getDevicesList(),
          states: this.getAllStatesRecord(),
        };
        client.sendJson(welcome);
        this.broadcastDevicesUpdate();
        this.emitStatus();
        break;
      }

      case 'ping': {
        const pong: WsPongMessage = {
          type: 'pong',
          clientSentAtMs: msg.clientSentAtMs,
          serverTimeMs: Date.now(),
        };
        client.sendJson(pong);
        break;
      }

      case 'state_update': {
        if (!msg.state) return;

        if (msg.state.isPlaying && msg.state.isActive && this.activeDeviceId !== deviceId) {
          this.switchActiveDevice(deviceId, 'local-play');
          this.broadcastDevicesUpdate();
        }

        const normalizedState: PlaybackState = {
          ...msg.state,
          ...identity,
          isActive: this.activeDeviceId === deviceId,
        };
        this.remoteStates.set(deviceId, normalizedState);

        const broadcast: WsStateUpdateMessage = {
          type: 'state_update',
          state: normalizedState,
        };
        this.wsServer?.broadcastJson(broadcast, client.id);
        this.emitStatus();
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

  private switchActiveDevice(newActiveDeviceId: string, transferIdPrefix = 'auto') {
    const prevActive = this.activeDeviceId;
    if (prevActive && prevActive !== newActiveDeviceId) {
      const pauseMsg: WsPauseForHandoffMessage = {
        type: 'pause_for_handoff',
        transferId: `${transferIdPrefix}-${Date.now()}`,
        newActiveDeviceId,
      };
      this.deliverPauseForHandoff(prevActive, pauseMsg);
    }
    this.activeDeviceId = newActiveDeviceId;
    this.desktopState.isActive = newActiveDeviceId === this.config.deviceId;
  }

  private deliverPauseForHandoff(targetDeviceId: string, msg: WsPauseForHandoffMessage) {
    if (targetDeviceId === this.config.deviceId) {
      this.desktopState.isActive = false;
      this.desktopState.isPlaying = false;
      this.hooks.onPauseForHandoff?.(msg);
      return;
    }
    const target = this.findClientByDeviceId(targetDeviceId);
    target?.client.sendJson(msg);
    const st = this.remoteStates.get(targetDeviceId);
    if (st) {
      st.isActive = false;
      st.isPlaying = false;
    }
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
      senderClient?.sendJson(err);
      return { ok: false, error: message };
    };
    const toDesktop = req.targetDeviceId === this.config.deviceId;
    const target = toDesktop ? undefined : this.findClientByDeviceId(req.targetDeviceId);
    if (!toDesktop && !target) {
      return fail('DEVICE_OFFLINE', 'Target device is offline');
    }

    const oldActive = this.activeDeviceId ?? this.config.deviceId;
    if (oldActive === req.targetDeviceId) return { ok: true };
    const auth = senderClient?.auth;
    const sourceState = auth?.deviceId === oldActive && req.snapshot?.currentTrack
      ? { ...req.snapshot, deviceId: auth.deviceId, deviceName: auth.deviceName, platform: auth.platform }
      : this.getStateForDevice(oldActive);
    if (!sourceState?.currentTrack) {
      return fail('TRANSFER_FAILED', 'No active track to transfer');
    }
    if (sourceState.currentTrack.source === 'local') {
      return fail('LOCAL_TRACK_UNSUPPORTED', 'Local files cannot be transferred across devices');
    }

    const snapshot = { ...sourceState };
    this.deliverPauseForHandoff(oldActive, {
      type: 'pause_for_handoff',
      transferId: req.transferId,
      newActiveDeviceId: req.targetDeviceId,
    });

    this.activeDeviceId = req.targetDeviceId;
    this.desktopState.isActive = req.targetDeviceId === this.config.deviceId;
    this.broadcastDevicesUpdate();

    const assumeMsg: WsAssumePlaybackMessage = {
      type: 'assume_playback',
      transferId: req.transferId,
      sourceDeviceId: snapshot.deviceId,
      snapshot,
      playImmediately: req.playImmediately,
    };

    if (toDesktop) {
      this.hooks.onAssumePlayback?.(assumeMsg);
    } else if (target!.client.sendJson(assumeMsg) === false) {
      this.handleWsDisconnect(target!.client);
      this.activeDeviceId = oldActive;
      this.desktopState.isActive = oldActive === this.config.deviceId;
      const prevState = this.getStateForDevice(oldActive);
      if (prevState) {
        prevState.isActive = true;
      }
      this.broadcastDevicesUpdate();
      this.emitStatus();
      return fail('DEVICE_OFFLINE', 'Target device is offline');
    }

    this.emitStatus();
    return { ok: true };
  }

  public updateDesktopState(partial: Omit<PlaybackState, 'deviceId' | 'deviceName' | 'platform' | 'isActive'>) {
    const wasPlaying = this.desktopState.isPlaying;
    const isNowActive =
      partial.isPlaying && !wasPlaying && this.activeDeviceId !== this.config.deviceId;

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
      state: this.desktopState,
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

  public unpairDevice(deviceId: string) {
    this.remoteStates.delete(deviceId);
    this.config.pairedDevices = this.config.pairedDevices.filter((d) => d.deviceId !== deviceId);
    for (const [cid, conn] of this.connectedClients.entries()) {
      if (conn.deviceId === deviceId) {
        this.connectedClients.delete(cid);
        conn.client.close(4001, 'Unpaired');
      }
    }
    if (this.activeDeviceId === deviceId) {
      this.activeDeviceId = this.config.deviceId;
      this.desktopState.isActive = true;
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
      list.push({
        deviceId: paired.deviceId,
        deviceName: paired.deviceName,
        platform: paired.platform,
        isOnline: false,
        isActive: false,
        lastSeenAtMs: paired.lastSeenAtMs ?? paired.pairedAtMs,
      });
    }

    return list;
  }

  private getAllStatesRecord(): Record<string, PlaybackState> {
    const record: Record<string, PlaybackState> = {
      [this.config.deviceId]: this.desktopState,
    };
    for (const [devId, st] of this.remoteStates.entries()) {
      record[devId] = st;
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

export function getLocalAddresses(): Array<{
  iface: string;
  address: string;
  isTailscale: boolean;
}> {
  const result: Array<{ iface: string; address: string; isTailscale: boolean }> = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const isTailscale =
        isTailscaleIp(addr.address) || name.toLowerCase().includes('tailscale');
      result.push({ iface: name, address: addr.address, isTailscale });
    }
  }
  return result.sort((a, b) => Number(b.isTailscale) - Number(a.isTailscale));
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
