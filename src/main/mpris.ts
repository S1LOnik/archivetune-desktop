/**
 * mpris.ts — Pure-TypeScript D-Bus MPRIS2 server (org.mpris.MediaPlayer2.archivetune)
 *
 * Implements the D-Bus wire protocol over $DBUS_SESSION_BUS_ADDRESS with zero native
 * or Python dependencies, enabling media keys, playerctl, KDE Connect, and Waybar
 * MPRIS widgets to control ArchiveTune natively.
 */

import net from 'net';

export type MprisLoopStatus = 'None' | 'Track' | 'Playlist';

export interface MprisTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration: number;
}

export interface MprisCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onPlayPause: () => void;
  onStop: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (offsetSeconds: number) => void;
  onSetPosition: (positionSeconds: number) => void;
  onSetVolume: (volume: number) => void;
  onSetLoopStatus?: (loopStatus: MprisLoopStatus) => void;
  onSetShuffle?: (shuffle: boolean) => void;
  onRaise: () => void;
  onQuit: () => void;
}

// D-Bus message types & flags
const MSG_METHOD_CALL = 1;
const MSG_METHOD_RETURN = 2;
const MSG_ERROR = 3;
const MSG_SIGNAL = 4;

// Header field codes
const HDR_PATH = 1;
const HDR_INTERFACE = 2;
const HDR_MEMBER = 3;
const HDR_ERROR_NAME = 4;
const HDR_REPLY_SERIAL = 5;
const HDR_DESTINATION = 6;
const HDR_SENDER = 7;
const HDR_SIGNATURE = 8;

const INTROSPECTION_XML = `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node name="/org/mpris/MediaPlayer2">
  <interface name="org.freedesktop.DBus.Introspectable">
    <method name="Introspect">
      <arg name="xml_data" type="s" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get">
      <arg name="interface_name" type="s" direction="in"/>
      <arg name="property_name" type="s" direction="in"/>
      <arg name="value" type="v" direction="out"/>
    </method>
    <method name="GetAll">
      <arg name="interface_name" type="s" direction="in"/>
      <arg name="properties" type="a{sv}" direction="out"/>
    </method>
    <method name="Set">
      <arg name="interface_name" type="s" direction="in"/>
      <arg name="property_name" type="s" direction="in"/>
      <arg name="value" type="v" direction="in"/>
    </method>
    <signal name="PropertiesChanged">
      <arg name="interface_name" type="s"/>
      <arg name="changed_properties" type="a{sv}"/>
      <arg name="invalidated_properties" type="as"/>
    </signal>
  </interface>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
    <method name="Quit"/>
    <property name="CanQuit" type="b" access="read"/>
    <property name="CanRaise" type="b" access="read"/>
    <property name="HasTrackList" type="b" access="read"/>
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
    <property name="SupportedUriSchemes" type="as" access="read"/>
    <property name="SupportedMimeTypes" type="as" access="read"/>
  </interface>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="Pause"/>
    <method name="PlayPause"/>
    <method name="Stop"/>
    <method name="Play"/>
    <method name="Seek">
      <arg name="Offset" type="x" direction="in"/>
    </method>
    <method name="SetPosition">
      <arg name="TrackId" type="o" direction="in"/>
      <arg name="Position" type="x" direction="in"/>
    </method>
    <signal name="Seeked">
      <arg name="Position" type="x"/>
    </signal>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="LoopStatus" type="s" access="readwrite"/>
    <property name="Rate" type="d" access="readwrite"/>
    <property name="Shuffle" type="b" access="readwrite"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Volume" type="d" access="readwrite"/>
    <property name="Position" type="x" access="read"/>
    <property name="MinimumRate" type="d" access="read"/>
    <property name="MaximumRate" type="d" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanPause" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
    <property name="CanControl" type="b" access="read"/>
  </interface>
</node>`;

class DbusWriter {
  private chunks: Buffer[] = [];
  private len = 0;

  align(boundary: number): void {
    const rem = this.len % boundary;
    if (rem !== 0) {
      const pad = boundary - rem;
      this.chunks.push(Buffer.alloc(pad));
      this.len += pad;
    }
  }

  writeByte(v: number): void {
    const b = Buffer.alloc(1);
    b.writeUInt8(v & 0xff, 0);
    this.chunks.push(b);
    this.len += 1;
  }

  writeBool(v: boolean): void {
    this.writeUInt32(v ? 1 : 0);
  }

  writeUInt32(v: number): void {
    this.align(4);
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }

  writeInt64(v: bigint): void {
    this.align(8);
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(v, 0);
    this.chunks.push(b);
    this.len += 8;
  }

  writeDouble(v: number): void {
    this.align(8);
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v, 0);
    this.chunks.push(b);
    this.len += 8;
  }

  writeString(s: string): void {
    const strBuf = Buffer.from(s, 'utf-8');
    this.writeUInt32(strBuf.length);
    this.chunks.push(strBuf);
    this.chunks.push(Buffer.from([0]));
    this.len += strBuf.length + 1;
  }

  writeSignature(sig: string): void {
    const sigBuf = Buffer.from(sig, 'utf-8');
    this.writeByte(sigBuf.length);
    this.chunks.push(sigBuf);
    this.chunks.push(Buffer.from([0]));
    this.len += sigBuf.length + 1;
  }

  writeVariant(sig: string, writeVal: (w: DbusWriter) => void): void {
    this.writeSignature(sig);
    writeVal(this);
  }

  writeStringArray(arr: string[]): void {
    const inner = new DbusWriter();
    for (const s of arr) {
      inner.writeString(s);
    }
    const buf = inner.toBuffer();
    this.writeUInt32(buf.length);
    this.align(4);
    this.chunks.push(buf);
    this.len += buf.length;
  }

  writeDictSV(entries: Array<[string, string, (w: DbusWriter) => void]>): void {
    this.align(4);
    const sizeIdx = this.chunks.length;
    const sizeBuf = Buffer.alloc(4);
    this.chunks.push(sizeBuf);
    this.len += 4;

    this.align(8);
    const startLen = this.len;

    for (const [key, sig, fn] of entries) {
      this.align(8);
      this.writeString(key);
      this.writeVariant(sig, fn);
    }

    sizeBuf.writeUInt32LE(this.len - startLen, 0);
    void sizeIdx;
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks, this.len);
  }
}

class DbusReader {
  offset = 0;
  constructor(private buf: Buffer, private le = true) {}

  align(boundary: number): void {
    const rem = this.offset % boundary;
    if (rem !== 0) this.offset += boundary - rem;
  }

  readByte(): number {
    return this.buf.readUInt8(this.offset++);
  }

  readUInt32(): number {
    this.align(4);
    const v = this.le ? this.buf.readUInt32LE(this.offset) : this.buf.readUInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  readInt64(): bigint {
    this.align(8);
    const v = this.le ? this.buf.readBigInt64LE(this.offset) : this.buf.readBigInt64BE(this.offset);
    this.offset += 8;
    return v;
  }

  readDouble(): number {
    this.align(8);
    const v = this.le ? this.buf.readDoubleLE(this.offset) : this.buf.readDoubleBE(this.offset);
    this.offset += 8;
    return v;
  }

  readString(): string {
    const len = this.readUInt32();
    const s = this.buf.toString('utf-8', this.offset, this.offset + len);
    this.offset += len + 1;
    return s;
  }

  readSignature(): string {
    const len = this.readByte();
    const s = this.buf.toString('utf-8', this.offset, this.offset + len);
    this.offset += len + 1;
    return s;
  }

  readVariant(): { sig: string; value: unknown } {
    const sig = this.readSignature();
    if (sig === 's' || sig === 'o') return { sig, value: this.readString() };
    if (sig === 'b') return { sig, value: this.readUInt32() !== 0 };
    if (sig === 'd') return { sig, value: this.readDouble() };
    if (sig === 'x') return { sig, value: this.readInt64() };
    if (sig === 'u') return { sig, value: this.readUInt32() };
    return { sig, value: null };
  }
}

interface ParsedMessage {
  type: number;
  serial: number;
  path?: string;
  iface?: string;
  member?: string;
  destination?: string;
  sender?: string;
  replySerial?: number;
  signature?: string;
  body: Buffer;
  le: boolean;
}

function buildDbusMessage(
  type: number,
  serial: number,
  headers: Array<[number, string, (w: DbusWriter) => void]>,
  body: Buffer = Buffer.alloc(0)
): Buffer {
  const hdr = new DbusWriter();
  hdr.writeByte('l'.charCodeAt(0)); // Little-endian
  hdr.writeByte(type);
  hdr.writeByte(0); // flags
  hdr.writeByte(1); // protocol version
  hdr.writeUInt32(body.length);
  hdr.writeUInt32(serial);

  // Header fields array a(yv)
  const fieldsWriter = new DbusWriter();
  for (const [code, sig, fn] of headers) {
    fieldsWriter.align(8);
    fieldsWriter.writeByte(code);
    fieldsWriter.writeVariant(sig, fn);
  }
  const fieldsBuf = fieldsWriter.toBuffer();
  hdr.writeUInt32(fieldsBuf.length);
  hdr.align(8);
  const headerPrefix = hdr.toBuffer();
  const fullHeaderLen = headerPrefix.length + fieldsBuf.length;
  const padLen = (8 - (fullHeaderLen % 8)) % 8;

  return Buffer.concat([headerPrefix, fieldsBuf, Buffer.alloc(padLen), body]);
}

function parseDbusAddress(addr: string): string | null {
  for (const part of addr.split(';')) {
    if (part.startsWith('unix:path=')) {
      const rest = part.slice('unix:path='.length);
      return rest.split(',')[0];
    }
  }
  return null;
}

export class MprisService {
  private socket: net.Socket | null = null;
  private serial = 1;
  private authenticated = false;
  private rxBuf = Buffer.alloc(0);

  private track: MprisTrack | null = null;
  private isPlaying = false;
  private positionSec = 0;
  private volume = 0.8;
  private rate = 1.0;
  private loopStatus: MprisLoopStatus = 'None';
  private shuffle = false;
  private canGoNext = false;
  private canGoPrevious = false;

  constructor(private callbacks: MprisCallbacks) {}

  start(): void {
    const addr = process.env.DBUS_SESSION_BUS_ADDRESS;
    if (!addr) return;
    const sockPath = parseDbusAddress(addr);
    if (!sockPath) return;

    try {
      this.socket = net.createConnection(sockPath);
      this.socket.on('connect', () => {
        const uidHex = Buffer.from(String(process.getuid?.() ?? 1000), 'ascii').toString('hex');
        this.socket?.write(`\0AUTH EXTERNAL ${uidHex}\r\n`);
      });

      this.socket.on('data', (chunk: Buffer) => this.onData(chunk));
      this.socket.on('error', () => {
        this.socket = null;
      });
      this.socket.on('close', () => {
        this.socket = null;
        this.authenticated = false;
      });
    } catch {
      this.socket = null;
    }
  }

  stop(): void {
    if (this.socket) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }

  updateTrack(track: MprisTrack | null, isPlaying = false, positionSec = 0): void {
    this.track = track;
    this.isPlaying = !!track && isPlaying;
    this.positionSec = track ? positionSec : 0;
    this.emitPropertiesChanged('org.mpris.MediaPlayer2.Player', [
      ['Metadata', 'a{sv}', (w) => this.writeMetadata(w)],
      ['PlaybackStatus', 's', (w) => w.writeString(this.playbackStatus())],
      ['CanGoNext', 'b', (w) => w.writeBool(this.canGoNext)],
      ['CanGoPrevious', 'b', (w) => w.writeBool(this.canGoPrevious)],
    ]);
  }

  updatePlayback(isPlaying: boolean, positionSec: number, durationSec?: number): void {
    const statusChanged = this.isPlaying !== isPlaying;
    this.isPlaying = isPlaying;
    this.positionSec = positionSec;
    if (this.track && durationSec && Number.isFinite(durationSec) && durationSec > 0 && this.track.duration !== durationSec) {
      this.track = { ...this.track, duration: durationSec };
      this.emitPropertiesChanged('org.mpris.MediaPlayer2.Player', [
        ['Metadata', 'a{sv}', (w) => this.writeMetadata(w)],
      ]);
    }
    if (statusChanged) {
      this.emitPropertiesChanged('org.mpris.MediaPlayer2.Player', [
        ['PlaybackStatus', 's', (w) => w.writeString(this.playbackStatus())],
      ]);
    }
  }

  updateVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.emitPropertiesChanged('org.mpris.MediaPlayer2.Player', [
      ['Volume', 'd', (w) => w.writeDouble(this.volume)],
    ]);
  }

  updatePlaybackMode(loopStatus: MprisLoopStatus, shuffle: boolean): void {
    const changed: Array<[string, string, (w: DbusWriter) => void]> = [];
    if (this.loopStatus !== loopStatus) {
      this.loopStatus = loopStatus;
      changed.push(['LoopStatus', 's', (w) => w.writeString(this.loopStatus)]);
    }
    if (this.shuffle !== shuffle) {
      this.shuffle = shuffle;
      changed.push(['Shuffle', 'b', (w) => w.writeBool(this.shuffle)]);
    }
    if (changed.length > 0) {
      this.emitPropertiesChanged('org.mpris.MediaPlayer2.Player', changed);
    }
  }

  updateQueueCapabilities(canGoNext: boolean, canGoPrevious: boolean): void {
    const changed: Array<[string, string, (w: DbusWriter) => void]> = [];
    if (this.canGoNext !== canGoNext) {
      this.canGoNext = canGoNext;
      changed.push(['CanGoNext', 'b', (w) => w.writeBool(this.canGoNext)]);
    }
    if (this.canGoPrevious !== canGoPrevious) {
      this.canGoPrevious = canGoPrevious;
      changed.push(['CanGoPrevious', 'b', (w) => w.writeBool(this.canGoPrevious)]);
    }
    if (changed.length > 0) {
      this.emitPropertiesChanged('org.mpris.MediaPlayer2.Player', changed);
    }
  }

  emitSeeked(positionSec: number): void {
    this.positionSec = positionSec;
    if (!this.socket || !this.authenticated) return;
    const body = new DbusWriter();
    body.writeInt64(BigInt(Math.max(0, Math.round(positionSec * 1_000_000))));
    const msg = buildDbusMessage(
      MSG_SIGNAL,
      this.nextSerial(),
      [
        [HDR_PATH, 'o', (w) => w.writeString('/org/mpris/MediaPlayer2')],
        [HDR_INTERFACE, 's', (w) => w.writeString('org.mpris.MediaPlayer2.Player')],
        [HDR_MEMBER, 's', (w) => w.writeString('Seeked')],
        [HDR_SIGNATURE, 'g', (w) => w.writeSignature('x')],
      ],
      body.toBuffer()
    );
    this.socket.write(msg);
  }

  private nextSerial(): number {
    return this.serial++;
  }

  private playbackStatus(): string {
    if (!this.track) return 'Stopped';
    return this.isPlaying ? 'Playing' : 'Paused';
  }

  private onData(chunk: Buffer): void {
    this.rxBuf = Buffer.concat([this.rxBuf, chunk]);

    if (!this.authenticated) {
      const idx = this.rxBuf.indexOf('\r\n');
      if (idx === -1) return;
      const line = this.rxBuf.toString('utf-8', 0, idx);
      this.rxBuf = this.rxBuf.subarray(idx + 2);
      if (line.startsWith('OK ')) {
        this.authenticated = true;
        this.socket?.write('BEGIN\r\n');
        this.sendHelloAndRequestName();
      }
      if (this.rxBuf.length === 0) return;
    }

    while (this.rxBuf.length >= 16) {
      const le = this.rxBuf[0] === 'l'.charCodeAt(0);
      const bodyLen = le ? this.rxBuf.readUInt32LE(4) : this.rxBuf.readUInt32BE(4);
      const fieldsLen = le ? this.rxBuf.readUInt32LE(12) : this.rxBuf.readUInt32BE(12);
      const headerTotal = 16 + fieldsLen;
      const headerPadded = headerTotal + ((8 - (headerTotal % 8)) % 8);
      const totalLen = headerPadded + bodyLen;

      if (this.rxBuf.length < totalLen) break;

      const msgBuf = this.rxBuf.subarray(0, totalLen);
      this.rxBuf = this.rxBuf.subarray(totalLen);
      const parsed = this.parseMessage(msgBuf, le, headerPadded, bodyLen);
      if (parsed && parsed.type === MSG_METHOD_CALL) {
        this.handleMethodCall(parsed);
      }
    }
  }

  private parseMessage(
    buf: Buffer,
    le: boolean,
    headerPadded: number,
    bodyLen: number
  ): ParsedMessage | null {
    const type = buf[1];
    const serial = le ? buf.readUInt32LE(8) : buf.readUInt32BE(8);
    const fieldsLen = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12);

    const reader = new DbusReader(buf.subarray(16, 16 + fieldsLen), le);
    const msg: ParsedMessage = {
      type,
      serial,
      body: buf.subarray(headerPadded, headerPadded + bodyLen),
      le,
    };

    while (reader.offset < fieldsLen) {
      reader.align(8);
      if (reader.offset >= fieldsLen) break;
      const code = reader.readByte();
      const { value } = reader.readVariant();
      if (code === HDR_PATH) msg.path = String(value);
      else if (code === HDR_INTERFACE) msg.iface = String(value);
      else if (code === HDR_MEMBER) msg.member = String(value);
      else if (code === HDR_DESTINATION) msg.destination = String(value);
      else if (code === HDR_SENDER) msg.sender = String(value);
      else if (code === HDR_SIGNATURE) msg.signature = String(value);
    }

    return msg;
  }

  private sendHelloAndRequestName(): void {
    if (!this.socket) return;
    const hello = buildDbusMessage(MSG_METHOD_CALL, this.nextSerial(), [
      [HDR_PATH, 'o', (w) => w.writeString('/org/freedesktop/DBus')],
      [HDR_DESTINATION, 's', (w) => w.writeString('org.freedesktop.DBus')],
      [HDR_INTERFACE, 's', (w) => w.writeString('org.freedesktop.DBus')],
      [HDR_MEMBER, 's', (w) => w.writeString('Hello')],
    ]);
    this.socket.write(hello);

    const reqBody = new DbusWriter();
    reqBody.writeString('org.mpris.MediaPlayer2.archivetune');
    reqBody.writeUInt32(0);
    const reqName = buildDbusMessage(
      MSG_METHOD_CALL,
      this.nextSerial(),
      [
        [HDR_PATH, 'o', (w) => w.writeString('/org/freedesktop/DBus')],
        [HDR_DESTINATION, 's', (w) => w.writeString('org.freedesktop.DBus')],
        [HDR_INTERFACE, 's', (w) => w.writeString('org.freedesktop.DBus')],
        [HDR_MEMBER, 's', (w) => w.writeString('RequestName')],
        [HDR_SIGNATURE, 'g', (w) => w.writeSignature('su')],
      ],
      reqBody.toBuffer()
    );
    this.socket.write(reqName);
  }

  private sendReply(replySerial: number, destination: string | undefined, sig: string, body: Buffer): void {
    if (!this.socket || !this.authenticated) return;
    const headers: Array<[number, string, (w: DbusWriter) => void]> = [
      [HDR_REPLY_SERIAL, 'u', (w) => w.writeUInt32(replySerial)],
    ];
    if (destination) headers.push([HDR_DESTINATION, 's', (w) => w.writeString(destination)]);
    if (sig) headers.push([HDR_SIGNATURE, 'g', (w) => w.writeSignature(sig)]);
    this.socket.write(buildDbusMessage(MSG_METHOD_RETURN, this.nextSerial(), headers, body));
  }

  private sendError(replySerial: number, destination: string | undefined, errorName: string, message: string): void {
    if (!this.socket || !this.authenticated) return;
    const body = new DbusWriter();
    body.writeString(message);
    const headers: Array<[number, string, (w: DbusWriter) => void]> = [
      [HDR_ERROR_NAME, 's', (w) => w.writeString(errorName)],
      [HDR_REPLY_SERIAL, 'u', (w) => w.writeUInt32(replySerial)],
      [HDR_SIGNATURE, 'g', (w) => w.writeSignature('s')],
    ];
    if (destination) headers.push([HDR_DESTINATION, 's', (w) => w.writeString(destination)]);
    this.socket.write(
      buildDbusMessage(
        MSG_ERROR,
        this.nextSerial(),
        headers,
        body.toBuffer()
      )
    );
  }

  private emitPropertiesChanged(
    ifaceName: string,
    changed: Array<[string, string, (w: DbusWriter) => void]>
  ): void {
    if (!this.socket || !this.authenticated) return;
    const body = new DbusWriter();
    body.writeString(ifaceName);
    body.writeDictSV(changed);
    body.writeStringArray([]);
    this.socket.write(
      buildDbusMessage(
        MSG_SIGNAL,
        this.nextSerial(),
        [
          [HDR_PATH, 'o', (w) => w.writeString('/org/mpris/MediaPlayer2')],
          [HDR_INTERFACE, 's', (w) => w.writeString('org.freedesktop.DBus.Properties')],
          [HDR_MEMBER, 's', (w) => w.writeString('PropertiesChanged')],
          [HDR_SIGNATURE, 'g', (w) => w.writeSignature('sa{sv}as')],
        ],
        body.toBuffer()
      )
    );
  }

  private writeMetadata(w: DbusWriter): void {
    if (!this.track) {
      w.writeDictSV([]);
      return;
    }
    const safeId = this.track.id.replace(/[^a-zA-Z0-9_]/g, '_') || 'track';
    const trackObjPath = `/org/mpris/MediaPlayer2/Track/${safeId}`;
    const lengthUs = BigInt(Math.max(0, Math.round((this.track.duration || 0) * 1_000_000)));
    const entries: Array<[string, string, (w: DbusWriter) => void]> = [
      ['mpris:trackid', 'o', (dw) => dw.writeString(trackObjPath)],
      ['mpris:length', 'x', (dw) => dw.writeInt64(lengthUs)],
      ['xesam:title', 's', (dw) => dw.writeString(this.track?.title || '')],
      ['xesam:artist', 'as', (dw) => dw.writeStringArray([this.track?.artist || 'Unknown Artist'])],
    ];
    if (this.track.album) {
      entries.push(['xesam:album', 's', (dw) => dw.writeString(this.track?.album || '')]);
    }
    if (this.track.thumbnail) {
      entries.push(['mpris:artUrl', 's', (dw) => dw.writeString(this.track?.thumbnail || '')]);
    }
    w.writeDictSV(entries);
  }

  private writeRootProps(w: DbusWriter): void {
    w.writeDictSV([
      ['CanQuit', 'b', (dw) => dw.writeBool(true)],
      ['CanRaise', 'b', (dw) => dw.writeBool(true)],
      ['HasTrackList', 'b', (dw) => dw.writeBool(false)],
      ['Identity', 's', (dw) => dw.writeString('ArchiveTune')],
      ['DesktopEntry', 's', (dw) => dw.writeString('archivetune')],
      ['SupportedUriSchemes', 'as', (dw) => dw.writeStringArray(['file', 'http', 'https'])],
      ['SupportedMimeTypes', 'as', (dw) => dw.writeStringArray(['audio/mpeg', 'audio/flac', 'audio/ogg', 'audio/webm'])],
    ]);
  }

  private writePlayerProps(w: DbusWriter): void {
    const posUs = BigInt(Math.max(0, Math.round(this.positionSec * 1_000_000)));
    w.writeDictSV([
      ['PlaybackStatus', 's', (dw) => dw.writeString(this.playbackStatus())],
      ['LoopStatus', 's', (dw) => dw.writeString(this.loopStatus)],
      ['Rate', 'd', (dw) => dw.writeDouble(this.rate)],
      ['Shuffle', 'b', (dw) => dw.writeBool(this.shuffle)],
      ['Metadata', 'a{sv}', (dw) => this.writeMetadata(dw)],
      ['Volume', 'd', (dw) => dw.writeDouble(this.volume)],
      ['Position', 'x', (dw) => dw.writeInt64(posUs)],
      ['MinimumRate', 'd', (dw) => dw.writeDouble(0.5)],
      ['MaximumRate', 'd', (dw) => dw.writeDouble(2.0)],
      ['CanGoNext', 'b', (dw) => dw.writeBool(this.canGoNext)],
      ['CanGoPrevious', 'b', (dw) => dw.writeBool(this.canGoPrevious)],
      ['CanPlay', 'b', (dw) => dw.writeBool(true)],
      ['CanPause', 'b', (dw) => dw.writeBool(true)],
      ['CanSeek', 'b', (dw) => dw.writeBool(true)],
      ['CanControl', 'b', (dw) => dw.writeBool(true)],
    ]);
  }

  private handleMethodCall(msg: ParsedMessage): void {
    const member = msg.member || '';
    const iface = msg.iface || '';

    if (iface === 'org.freedesktop.DBus.Introspectable' && member === 'Introspect') {
      const body = new DbusWriter();
      body.writeString(INTROSPECTION_XML);
      this.sendReply(msg.serial, msg.sender, 's', body.toBuffer());
      return;
    }

    if (iface === 'org.freedesktop.DBus.Properties') {
      const r = new DbusReader(msg.body, msg.le);
      if (member === 'GetAll') {
        const targetIface = r.readString();
        const body = new DbusWriter();
        if (targetIface === 'org.mpris.MediaPlayer2') this.writeRootProps(body);
        else this.writePlayerProps(body);
        this.sendReply(msg.serial, msg.sender, 'a{sv}', body.toBuffer());
        return;
      }
      if (member === 'Get') {
        const targetIface = r.readString();
        const prop = r.readString();
        const body = new DbusWriter();
        if (!this.writeSingleProperty(body, targetIface, prop)) {
          this.sendError(msg.serial, msg.sender, 'org.freedesktop.DBus.Error.UnknownProperty', `Unknown property ${prop}`);
          return;
        }
        this.sendReply(msg.serial, msg.sender, 'v', body.toBuffer());
        return;
      }
      if (member === 'Set') {
        const _targetIface = r.readString();
        const prop = r.readString();
        const { value } = r.readVariant();
        if (prop === 'Volume' && typeof value === 'number') {
          this.callbacks.onSetVolume(Math.max(0, Math.min(1, value)));
        } else if (prop === 'Shuffle') {
          if (typeof value !== 'boolean') {
            this.sendError(msg.serial, msg.sender, 'org.freedesktop.DBus.Error.InvalidArgs', 'Shuffle must be a boolean');
            return;
          }
          this.updatePlaybackMode(this.loopStatus, value);
          this.callbacks.onSetShuffle?.(value);
        } else if (prop === 'LoopStatus') {
          if (value !== 'None' && value !== 'Track' && value !== 'Playlist') {
            this.sendError(msg.serial, msg.sender, 'org.freedesktop.DBus.Error.InvalidArgs', `Invalid LoopStatus: ${String(value)}`);
            return;
          }
          this.updatePlaybackMode(value, this.shuffle);
          this.callbacks.onSetLoopStatus?.(value);
        }
        this.sendReply(msg.serial, msg.sender, '', Buffer.alloc(0));
        return;
      }
    }

    if (iface === 'org.mpris.MediaPlayer2') {
      if (member === 'Raise') this.callbacks.onRaise();
      else if (member === 'Quit') this.callbacks.onQuit();
      this.sendReply(msg.serial, msg.sender, '', Buffer.alloc(0));
      return;
    }

    if (iface === 'org.mpris.MediaPlayer2.Player') {
      if (member === 'Play') this.callbacks.onPlay();
      else if (member === 'Pause') this.callbacks.onPause();
      else if (member === 'PlayPause') this.callbacks.onPlayPause();
      else if (member === 'Stop') this.callbacks.onStop();
      else if (member === 'Next') this.callbacks.onNext();
      else if (member === 'Previous') this.callbacks.onPrevious();
      else if (member === 'Seek') {
        const r = new DbusReader(msg.body, msg.le);
        const offsetUs = r.readInt64();
        this.callbacks.onSeek(Number(offsetUs) / 1_000_000);
      } else if (member === 'SetPosition') {
        const r = new DbusReader(msg.body, msg.le);
        r.readString(); // TrackId
        const posUs = r.readInt64();
        this.callbacks.onSetPosition(Number(posUs) / 1_000_000);
      }
      this.sendReply(msg.serial, msg.sender, '', Buffer.alloc(0));
      return;
    }

    this.sendError(msg.serial, msg.sender, 'org.freedesktop.DBus.Error.UnknownMethod', `Unknown method ${iface}.${member}`);
  }

  private writeSingleProperty(body: DbusWriter, iface: string, prop: string): boolean {
    if (iface === 'org.mpris.MediaPlayer2') {
      if (prop === 'Identity') { body.writeVariant('s', (w) => w.writeString('ArchiveTune')); return true; }
      if (prop === 'DesktopEntry') { body.writeVariant('s', (w) => w.writeString('archivetune')); return true; }
      if (prop === 'CanQuit' || prop === 'CanRaise') { body.writeVariant('b', (w) => w.writeBool(true)); return true; }
      if (prop === 'HasTrackList') { body.writeVariant('b', (w) => w.writeBool(false)); return true; }
      return false;
    }

    if (iface === 'org.mpris.MediaPlayer2.Player') {
      if (prop === 'PlaybackStatus') { body.writeVariant('s', (w) => w.writeString(this.playbackStatus())); return true; }
      if (prop === 'LoopStatus') { body.writeVariant('s', (w) => w.writeString(this.loopStatus)); return true; }
      if (prop === 'Shuffle') { body.writeVariant('b', (w) => w.writeBool(this.shuffle)); return true; }
      if (prop === 'Metadata') { body.writeVariant('a{sv}', (w) => this.writeMetadata(w)); return true; }
      if (prop === 'Volume') { body.writeVariant('d', (w) => w.writeDouble(this.volume)); return true; }
      if (prop === 'Position') {
        const posUs = BigInt(Math.max(0, Math.round(this.positionSec * 1_000_000)));
        body.writeVariant('x', (w) => w.writeInt64(posUs));
        return true;
      }
      if (prop === 'Rate') { body.writeVariant('d', (w) => w.writeDouble(this.rate)); return true; }
      if (prop === 'MinimumRate') { body.writeVariant('d', (w) => w.writeDouble(0.5)); return true; }
      if (prop === 'MaximumRate') { body.writeVariant('d', (w) => w.writeDouble(2.0)); return true; }
      if (prop === 'CanGoNext') { body.writeVariant('b', (w) => w.writeBool(this.canGoNext)); return true; }
      if (prop === 'CanGoPrevious') { body.writeVariant('b', (w) => w.writeBool(this.canGoPrevious)); return true; }
      if (
        prop === 'CanPlay' ||
        prop === 'CanPause' ||
        prop === 'CanSeek' ||
        prop === 'CanControl'
      ) {
        body.writeVariant('b', (w) => w.writeBool(true));
        return true;
      }
    }
    return false;
  }
}
