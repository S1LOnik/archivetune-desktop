import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DEFAULT_THEME_ACCENT_COLOR,
  parseCaelestiaScheme,
  parsePywalColors,
  type WallpaperPalette,
} from '../shared/themeColorSource';

export interface WallpaperPalettePathOptions {
  caelestiaPath?: string;
  pywalPath?: string;
  fallbackColor?: string;
}

export interface WallpaperThemeWatcherOptions extends WallpaperPalettePathOptions {
  debounceMs?: number;
  pollIntervalMs?: number;
  onChange: (palette: WallpaperPalette) => void;
}

export function getDefaultWallpaperSchemePaths(homeDir = os.homedir()): {
  caelestiaPath: string;
  pywalPath: string;
} {
  return {
    caelestiaPath: path.join(homeDir, '.local', 'state', 'caelestia', 'scheme.json'),
    pywalPath: path.join(homeDir, '.cache', 'wal', 'colors.json'),
  };
}

const MAX_SCHEME_FILE_BYTES = 1024 * 1024;
let lastWarnedSchemeKey = '';

function warnInvalidSchemeOnce(key: string, message: string): void {
  if (lastWarnedSchemeKey === key) return;
  lastWarnedSchemeKey = key;
  console.warn(message);
}

function tryReadFile(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_SCHEME_FILE_BYTES) {
      if (stat.size > MAX_SCHEME_FILE_BYTES) {
        warnInvalidSchemeOnce(`size:${filePath}:${stat.size}`, `[wallpaperTheme] Ignoring oversized scheme file: ${filePath}`);
      }
      return null;
    }
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

export function readWallpaperPalette(options?: WallpaperPalettePathOptions): WallpaperPalette {
  const defaults = getDefaultWallpaperSchemePaths();
  const caelestiaPath = options?.caelestiaPath ?? defaults.caelestiaPath;
  const pywalPath = options?.pywalPath ?? defaults.pywalPath;
  const fallbackColor = options?.fallbackColor ?? DEFAULT_THEME_ACCENT_COLOR;

  const caelestiaRaw = tryReadFile(caelestiaPath);
  if (caelestiaRaw) {
    const parsed = parseCaelestiaScheme(caelestiaRaw);
    if (parsed) {
      lastWarnedSchemeKey = '';
      return parsed;
    }
    warnInvalidSchemeOnce(`caelestia:${caelestiaPath}:${caelestiaRaw.length}`, `[wallpaperTheme] Malformed Caelestia scheme JSON: ${caelestiaPath}`);
  }

  const pywalRaw = tryReadFile(pywalPath);
  if (pywalRaw) {
    const parsed = parsePywalColors(pywalRaw);
    if (parsed) {
      lastWarnedSchemeKey = '';
      return parsed;
    }
    warnInvalidSchemeOnce(`pywal:${pywalPath}:${pywalRaw.length}`, `[wallpaperTheme] Malformed pywal colors JSON: ${pywalPath}`);
  }

  return {
    seedColor: fallbackColor,
    gradientColors: [],
    source: 'default',
  };
}

export function serializeWallpaperPalette(palette: WallpaperPalette): string {
  return JSON.stringify(palette);
}

export class WallpaperThemeWatcher {
  private readonly caelestiaPath: string;
  private readonly pywalPath: string;
  private readonly fallbackColor: string;
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly onChange: (palette: WallpaperPalette) => void;

  private readonly watchers = new Map<string, fs.FSWatcher>();
  private debounceTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private lastSignature = '';
  private started = false;

  constructor(options: WallpaperThemeWatcherOptions) {
    const defaults = getDefaultWallpaperSchemePaths();
    this.caelestiaPath = options.caelestiaPath ?? defaults.caelestiaPath;
    this.pywalPath = options.pywalPath ?? defaults.pywalPath;
    this.fallbackColor = options.fallbackColor ?? DEFAULT_THEME_ACCENT_COLOR;
    this.debounceMs = options.debounceMs ?? 120;
    this.pollIntervalMs = options.pollIntervalMs ?? 2500;
    this.onChange = options.onChange;
  }

  public getCurrentPalette(): WallpaperPalette {
    const palette = readWallpaperPalette({
      caelestiaPath: this.caelestiaPath,
      pywalPath: this.pywalPath,
      fallbackColor: this.fallbackColor,
    });
    this.lastSignature = serializeWallpaperPalette(palette);
    return palette;
  }

  public start(): WallpaperPalette {
    if (this.started) {
      return this.getCurrentPalette();
    }
    this.started = true;
    const initial = this.getCurrentPalette();
    this.syncWatchers();

    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        this.syncWatchers();
        this.emitIfChanged();
      }, this.pollIntervalMs);
      this.pollTimer.unref?.();
    }

    return initial;
  }

  public destroy(): void {
    this.started = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        /* ignore */
      }
    }
    this.watchers.clear();
  }

  private scheduleCheck(): void {
    if (!this.started) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.emitIfChanged();
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  private emitIfChanged(): void {
    if (!this.started) return;
    const next = readWallpaperPalette({
      caelestiaPath: this.caelestiaPath,
      pywalPath: this.pywalPath,
      fallbackColor: this.fallbackColor,
    });
    const signature = serializeWallpaperPalette(next);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.onChange(next);
  }

  private syncWatchers(): void {
    const targets = [this.caelestiaPath, this.pywalPath];
    const desiredDirs = new Set(targets.map((targetFile) => path.dirname(targetFile)));
    for (const [watchedDir, watcher] of this.watchers.entries()) {
      if (!desiredDirs.has(watchedDir)) {
        try {
          watcher.close();
        } catch {
          /* ignore */
        }
        this.watchers.delete(watchedDir);
      }
    }
    for (const targetFile of targets) {
      const dir = path.dirname(targetFile);
      if (this.watchers.has(dir)) continue;
      if (!fs.existsSync(dir)) continue;

      const targetBase = path.basename(targetFile);
      try {
        const watcher = fs.watch(dir, (_eventType, filename) => {
          if (!filename || String(filename) === targetBase) {
            this.scheduleCheck();
          }
        });
        watcher.on('error', () => {
          try {
            watcher.close();
          } catch {
            /* ignore */
          }
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, watcher);
      } catch {
        /* directory unavailable; polling fallback handles it */
      }
    }
  }
}
