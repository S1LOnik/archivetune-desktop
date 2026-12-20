export type ThemeColorSource = 'wallpaper' | 'song' | 'manual';

export const DEFAULT_THEME_COLOR_SOURCE: ThemeColorSource = 'wallpaper';
export const DEFAULT_THEME_ACCENT_COLOR = '#cbb9f5';

const materialRoles = [
  'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
  'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
  'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
  'surface', 'surfaceDim', 'surfaceBright', 'surfaceContainerLowest',
  'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest',
  'surfaceVariant', 'onSurface', 'onSurfaceVariant', 'outline', 'outlineVariant', 'error', 'onError',
] as const;

export interface WallpaperPalette {
  material?: {
    mode: 'dark' | 'light';
    colors: Partial<Record<typeof materialRoles[number], string>>;
  };
  seedColor: string;
  gradientColors: string[];
  source: 'caelestia' | 'pywal' | 'default';
}

export interface LegacyThemeColorSettings {
  themeColorSource?: unknown;
  dynamicColorFromArt?: unknown;
}

export interface EffectiveThemeResolutionInput {
  themeColorSource: ThemeColorSource;
  seedColor: string;
  activeArtColor: string | null;
  activeArtGradientColors?: string[];
  wallpaperColor: string | null;
  wallpaperGradientColors?: string[];
  fallbackColor?: string;
}

export interface EffectiveThemeColor {
  color: string;
  gradients: string[];
  animate: boolean;
}

export function isThemeColorSource(value: unknown): value is ThemeColorSource {
  return value === 'wallpaper' || value === 'song' || value === 'manual';
}

/**
 * Resolves the active 3-way theme color source while preserving backward
 * compatibility with persisted boolean `dynamicColorFromArt` settings.
 */
export function resolveThemeColorSource(
  input?: LegacyThemeColorSettings | null,
): ThemeColorSource {
  if (input && isThemeColorSource(input.themeColorSource)) {
    return input.themeColorSource;
  }
  if (input && typeof input.dynamicColorFromArt === 'boolean') {
    return input.dynamicColorFromArt ? 'song' : 'manual';
  }
  return DEFAULT_THEME_COLOR_SOURCE;
}

/**
 * Normalizes 3-digit or 6-digit hex color strings (with or without `#`) into `#rrggbb`.
 */
export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const withoutHash = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{6}$/.test(withoutHash)) {
    return `#${withoutHash.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(withoutHash)) {
    const [r, g, b] = withoutHash.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function collectDistinctColors(candidates: unknown[], limit = 3): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = normalizeHexColor(candidate);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

/**
 * Parses `~/.local/state/caelestia/scheme.json`.
 * Caelestia stores hex colours inside `colours` without a leading `#`
 * (e.g. `colours.primary`, `colours.primary_paletteKeyColor`), though `#`
 * prefixes are also accepted.
 */
export function parseCaelestiaScheme(rawJson: string): WallpaperPalette | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;

    const rawColours =
      (parsed.colours && typeof parsed.colours === 'object' ? parsed.colours : null) ??
      (parsed.colors && typeof parsed.colors === 'object' ? parsed.colors : null);

    if (!rawColours || typeof rawColours !== 'object') return null;
    const colours = rawColours as Record<string, unknown>;

    const seedColor =
      normalizeHexColor(colours.primary) ??
      normalizeHexColor(colours.primary_paletteKeyColor) ??
      normalizeHexColor(colours.accent) ??
      normalizeHexColor(colours.secondary);

    if (!seedColor) return null;

    const gradientColors = collectDistinctColors([
      seedColor,
      colours.secondary,
      colours.tertiary,
      colours.primaryContainer,
    ]);

    const palette: WallpaperPalette = { seedColor, gradientColors, source: 'caelestia' };
    // Only import roles with a known polarity. Older schemes still work as seeds.
    if (parsed.mode === 'dark' || parsed.mode === 'light') {
      const colors: NonNullable<WallpaperPalette['material']>['colors'] = {};
      for (const role of materialRoles) {
        const color = normalizeHexColor(colours[role]);
        if (color) colors[role] = color;
      }
      palette.material = { mode: parsed.mode, colors };
    }
    return palette;
  } catch {
    return null;
  }
}

/**
 * Parses `~/.cache/wal/colors.json` (pywal palette).
 */
export function parsePywalColors(rawJson: string): WallpaperPalette | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;

    const colors =
      parsed.colors && typeof parsed.colors === 'object'
        ? (parsed.colors as Record<string, unknown>)
        : {};
    const special =
      parsed.special && typeof parsed.special === 'object'
        ? (parsed.special as Record<string, unknown>)
        : {};

    const seedColor =
      normalizeHexColor(colors.color4) ??
      normalizeHexColor(colors.color5) ??
      normalizeHexColor(colors.color6) ??
      normalizeHexColor(colors.color2) ??
      normalizeHexColor(colors.color1) ??
      normalizeHexColor(colors.color3) ??
      normalizeHexColor(special.cursor) ??
      normalizeHexColor(special.foreground);

    if (!seedColor) return null;

    const gradientColors = collectDistinctColors([
      seedColor,
      colors.color5,
      colors.color6,
      colors.color2,
      colors.color1,
    ]);

    return {
      seedColor,
      gradientColors,
      source: 'pywal',
    };
  } catch {
    return null;
  }
}

/**
 * Computes the effective seed color and optional backdrop gradients for the
 * selected `ThemeColorSource`.
 */
export function resolveEffectiveThemeColor(
  input: EffectiveThemeResolutionInput,
): EffectiveThemeColor {
  const manualSeed = normalizeHexColor(input.seedColor) ?? input.fallbackColor ?? DEFAULT_THEME_ACCENT_COLOR;

  switch (input.themeColorSource) {
    case 'wallpaper': {
      const wallpaperSeed = normalizeHexColor(input.wallpaperColor);
      if (wallpaperSeed) {
        return {
          color: wallpaperSeed,
          gradients: input.wallpaperGradientColors ?? [],
          animate: true,
        };
      }
      return {
        color: input.fallbackColor ?? DEFAULT_THEME_ACCENT_COLOR,
        gradients: [],
        animate: false,
      };
    }
    case 'song': {
      const artSeed = normalizeHexColor(input.activeArtColor);
      if (artSeed) {
        return {
          color: artSeed,
          gradients: input.activeArtGradientColors ?? [],
          animate: true,
        };
      }
      return {
        color: manualSeed,
        gradients: [],
        animate: false,
      };
    }
    case 'manual':
    default:
      return {
        color: manualSeed,
        gradients: [],
        animate: false,
      };
  }
}
