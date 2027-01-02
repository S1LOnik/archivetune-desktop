import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { getLikedTimestamp } from '../shared/libraryHelpers';
import { clampTempoRatio } from '../shared/lyricsTempoSync';
import type { DatabaseSchema } from './db';

const SECRET_SETTING_KEYS = [
  'musicCredentials',
  'tidalToken',
  'qobuzToken',
  'deezerArl',
  'soundcloudToken',
  'youtubeCookie',
  'lastfmApiKey',
  'lastfmSecret',
  'lastfmSessionKey',
  'listenBrainzToken',
  'poToken',
] as const;

function stripSecretSettings(settings: DatabaseSchema['settings']): Record<string, unknown> {
  const clean: Record<string, unknown> = { ...settings };
  for (const key of SECRET_SETTING_KEYS) {
    delete clean[key];
  }
  return clean;
}

function ensurePrivateFileMode(filePath: string): void {
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) fs.chmodSync(candidate, 0o600);
    } catch {
      // Non-fatal on filesystems without POSIX mode support
    }
  }
}

export type WriteSection = 'lean' | 'library' | 'history' | 'alignments';

export interface WriteRequest {
  revision: number;
  dir: string;
  db: DatabaseSchema;
  mirror: boolean;
  sections?: WriteSection[];
}

const SECTION_FILES: Record<WriteSection, string> = {
  lean: 'archivetune-state.json',
  library: 'archivetune-library.json',
  history: 'archivetune-history.json',
  alignments: 'archivetune-alignments.json',
};

const WRITE_ORDER: WriteSection[] = ['library', 'history', 'alignments', 'lean'];

type Rows = Map<string, string>;
let previous = new Map<string, Rows>();
let directory = '';
let schemaCheckedFile = '';

function sectionPayload(section: WriteSection, db: DatabaseSchema): unknown {
  if (section === 'library') {
    return {
      localTracks: db.localTracks,
      likedSongs: db.likedSongs,
      playlists: db.playlists,
    };
  }
  if (section === 'history') {
    return {
      history: db.history,
      stats: db.stats,
    };
  }
  if (section === 'alignments') {
    return {
      lyricsAlignments: db.lyricsAlignments,
    };
  }
  return {
    version: db.version,
    settings: db.settings,
    directories: db.directories,
    pinnedMixes: db.pinnedMixes,
    queueState: db.queueState,
    blockedArtists: db.blockedArtists,
    youtubeAuth: db.youtubeAuth,
    soundcloudAuth: db.soundcloudAuth,
    recognitionHistory: db.recognitionHistory,
  };
}

function writeJsonAtomic(target: string, payload: unknown): void {
  fs.writeFileSync(target + '.tmp', JSON.stringify(payload), { mode: 0o600 });
  fs.renameSync(target + '.tmp', target);
}

function literal(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  return `'${String(value ?? '').replaceAll("'", "''").replaceAll('\0', '')}'`;
}

function syncMirror(file: string, db: DatabaseSchema) {
  const next = new Map<string, Rows>();
  const statements: string[] = [];
  if (schemaCheckedFile !== file) {
    // CREATE IF NOT EXISTS leaves older mirrors without the playlist JSON column.
    if (fs.existsSync(file)) {
      const columns = execFileSync('sqlite3', ['-batch', '-noheader', '-cmd', '.timeout 3000', file,
        "SELECT lower(name) FROM pragma_table_info('playlists');"], { encoding: 'utf8', timeout: 5000 }).trim();
      if (columns && !columns.split('\n').includes('data')) {
        statements.push('ALTER TABLE playlists ADD COLUMN data TEXT;');
      }
      const alignColumns = execFileSync('sqlite3', ['-batch', '-noheader', '-cmd', '.timeout 3000', file,
        "SELECT lower(name) FROM pragma_table_info('lyrics_alignments');"], { encoding: 'utf8', timeout: 5000 }).trim();
      if (alignColumns && !alignColumns.split('\n').includes('lyrics_version_key')) {
        statements.push('ALTER TABLE lyrics_alignments ADD COLUMN lyrics_version_key TEXT;');
      }
    }
    statements.push(
      `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);`,
      `CREATE TABLE IF NOT EXISTS liked_songs (id TEXT PRIMARY KEY, title TEXT, artist TEXT, album TEXT, thumbnail TEXT, duration INTEGER, source TEXT, liked_at INTEGER);`,
      `CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT, source TEXT, track_count INTEGER, updated_at INTEGER, data TEXT);`,
      `CREATE TABLE IF NOT EXISTS history (pos INTEGER PRIMARY KEY, id TEXT, title TEXT, artist TEXT, source TEXT, data TEXT);`,
      `CREATE TABLE IF NOT EXISTS stats_tracks (id TEXT PRIMARY KEY, title TEXT, artist TEXT, count INTEGER, total_sec INTEGER, last_played_at INTEGER);`,
      `CREATE TABLE IF NOT EXISTS lyrics_alignments (track_id TEXT PRIMARY KEY, tempo_ratio REAL NOT NULL, offset_ms INTEGER NOT NULL, alignment_source TEXT NOT NULL, confidence REAL, lyrics_version_key TEXT, updated_at INTEGER NOT NULL);`
    );
    schemaCheckedFile = file;
  }

  function table(name: string, columns: string[], rows: unknown[][]) {
    const [key, ...fields] = columns;
    const before = previous.get(name);
    const current: Rows = new Map();
    next.set(name, current);
    for (const row of rows) current.set(literal(row[0]), row.map(literal).join(','));
    if (!before && name !== 'settings') {
      // Reconcile stale keys once after restart or an interrupted transaction.
      statements.push(`DELETE FROM ${name} WHERE ${key} NOT IN (${[...current.keys()].join(',')});`);
    } else if (before) {
      for (const id of before.keys()) {
        if (!current.has(id)) statements.push(`DELETE FROM ${name} WHERE ${key}=${id};`);
      }
    }
    const assignments = fields.map(f => `${f}=excluded.${f}`).join(',');
    const changed = fields.map(f => `${f} IS NOT excluded.${f}`).join(' OR ');
    for (const [id, values] of current) {
      if (before?.get(id) === values) continue;
      statements.push(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${values}) ON CONFLICT(${key}) DO UPDATE SET ${assignments} WHERE ${changed};`);
    }
  }

  table('settings', ['key', 'value'], [['app_settings', JSON.stringify(stripSecretSettings(db.settings))]]);
  table('liked_songs', ['id','title','artist','album','thumbnail','duration','source','liked_at'],
    db.likedSongs.slice(0, 5000).map(t => {
      const timestamp = getLikedTimestamp(t);
      return [t.id, t.title, t.artist, t.album, t.thumbnail, Math.round(t.duration || 0), t.source, timestamp > 0 ? timestamp : null];
    }));
  table('playlists', ['id','name','source','track_count','updated_at','data'],
    db.playlists.slice(0, 300).map(pl => [pl.id, pl.name, pl.source, pl.tracks.length, pl.updatedAt || 0, JSON.stringify(pl)]));
  table('lyrics_alignments', ['track_id','tempo_ratio','offset_ms','alignment_source','confidence','lyrics_version_key','updated_at'],
    Object.values(db.lyricsAlignments || {}).slice(0, 2000).map(a => [
      a.trackId, clampTempoRatio(a.tempoRatio), Math.round(a.offsetMs || 0), a.alignmentSource, a.confidence ?? null, a.lyricsVersionKey ?? null, Math.round(a.updatedAt || 0),
    ]));

  if (statements.length) {
    execFileSync('sqlite3', ['-bail', file], {
      input: ['.timeout 3000', 'BEGIN IMMEDIATE;', ...statements, 'COMMIT;', ''].join('\n'),
      timeout: 10000, stdio: ['pipe', 'ignore', 'pipe'],
    });
  }
  previous = next;
}

// Synchronous operations here serialize revisions without blocking Electron's event loop.
parentPort!.on('message', ({ revision, dir, db, mirror, sections }: WriteRequest) => {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const requested = new Set<WriteSection>(sections && sections.length ? sections : WRITE_ORDER);
    for (const section of WRITE_ORDER) {
      if (requested.has(section)) {
        writeJsonAtomic(path.join(dir, SECTION_FILES[section]), sectionPayload(section, db));
      }
    }
    const file = path.join(dir, 'archivetune.db');
    if (directory !== dir || !fs.existsSync(file)) {
      previous.clear();
      schemaCheckedFile = '';
    }
    directory = dir;
    if (mirror) syncMirror(file, db);
    ensurePrivateFileMode(file);
    parentPort!.postMessage({ revision });
  } catch (error) {
    previous.clear();
    schemaCheckedFile = '';
    parentPort!.postMessage({ revision, error: String(error) });
  }
});
