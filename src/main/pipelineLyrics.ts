import { createHash } from 'node:crypto';

export interface PipelineLyricsWord {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface PipelineLyricsRecord {
  schema_version: 1;
  hq_version?: number | null;
  instrumental?: boolean;
  content_sha256?: string;
  track: { title: string; artist: string; duration_ms: number; keys: string[] };
  lrc: string;
  words?: PipelineLyricsWord[];
}

const EXACT_KEY = /^(?:yt:[A-Za-z0-9_-]{11}|sp:[A-Za-z0-9]{22}|isrc:[A-Z]{2}[A-Z0-9]{3}[0-9]{7})$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

function normalize(value: string): string {
  return Array.from(value.normalize('NFKC'), character => character.toLowerCase())
    .join('').split(/\p{White_Space}+/u).filter(Boolean).join(' ');
}

export function pipelineMetadataKeys(title: string, artist: string, durationMs: number): string[] {
  const name = normalize(title);
  const performer = normalize(artist);
  if (!name || !performer || !Number.isFinite(durationMs) || durationMs <= 0) return [];
  const bucket = Math.floor(durationMs / 2000);
  const digest = createHash('sha256').update([name, performer, bucket].join('\0')).digest('hex');
  return [`norm:${digest}`, `meta:${name}|${performer}|${bucket}`];
}

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validText(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && /[^\p{White_Space}]/u.test(value) &&
    !/\p{Cc}/u.test(value) && Buffer.byteLength(value) <= maxBytes;
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function parsePipelineLyrics(value: unknown): PipelineLyricsRecord | undefined {
  if (!object(value) || value.schema_version !== 1 || !object(value.track)) return;
  const { title, artist, duration_ms, keys } = value.track;
  if (!validText(title, 1024) || !validText(artist, 1024) ||
      !integer(duration_ms, 1, 14_400_000) || !Array.isArray(keys) || keys.length > 64 ||
      !keys.every((key, index) => typeof key === 'string' && EXACT_KEY.test(key) &&
        (index === 0 || keys[index - 1] < key))) return;
  if (value.instrumental !== undefined && typeof value.instrumental !== 'boolean') return;
  const instrumental = value.instrumental === true;
  if (value.content_sha256 !== undefined && (typeof value.content_sha256 !== 'string' || !SHA256_HEX.test(value.content_sha256))) return;
  const { lrc } = value;
  if (typeof lrc !== 'string' || Buffer.byteLength(lrc) > 64 * 1024) return;
  const end = duration_ms + 2000;
  let previous = 0;
  if (!instrumental || lrc.trim().length > 0) {
    for (const line of lrc.replace(/\r?\n$/, '').split(/\r?\n/)) {
      const match = /^\[(\d{2,3}):([0-5]\d)\.(\d{2,3})\](.+)$/u.exec(line);
      if (!match || !validText(match[4], 64 * 1024)) return;
      const time = Number(match[1]) * 60_000 + Number(match[2]) * 1000 + Number(match[3].padEnd(3, '0'));
      if (time < previous || time > end) return;
      previous = time;
    }
  }
  const words: PipelineLyricsWord[] = [];
  if (value.words !== undefined) {
    if (!Array.isArray(value.words)) return;
    previous = 0;
    for (const word of value.words) {
      if (!object(word) || !integer(word.start_ms, previous, end) ||
          !integer(word.end_ms, word.start_ms, end) || !validText(word.text, 256)) return;
      words.push({ start_ms: word.start_ms, end_ms: word.end_ms, text: word.text });
      previous = word.start_ms;
    }
  }
  const record: PipelineLyricsRecord = {
    schema_version: 1,
    track: { title, artist, duration_ms, keys },
    lrc: instrumental && !lrc.trim() ? '' : lrc,
  };
  if (instrumental) record.instrumental = true;
  if (typeof value.content_sha256 === 'string') record.content_sha256 = value.content_sha256;
  if (value.hq_version != null && !integer(value.hq_version, 0, Number.MAX_SAFE_INTEGER)) return;
  if (value.hq_version !== undefined) record.hq_version = value.hq_version;
  if (words.length) record.words = words;
  return Buffer.byteLength(JSON.stringify(record)) <= 256 * 1024 ? record : undefined;
}

export function pipelineTrackPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^tracks\/([a-f0-9]{2})\/([a-f0-9]{64})\.json$/.exec(value);
  return Boolean(match && match[2].startsWith(match[1]));
}
