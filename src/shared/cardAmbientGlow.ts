export interface CardAmbientGlow {
  /** Comma-separated RGB triplet for CSS `rgba(var(--card-glow-rgb), alpha)`. */
  rgb: string;
  /** Normalized glow strength in [0, 1] scaled by cover vibrancy and luminance. */
  intensity: number;
  r: number;
  g: number;
  b: number;
}

interface HueBucket {
  weight: number;
  r: number;
  g: number;
  b: number;
}

const HUE_BUCKET_COUNT = 18;
const MIN_ALPHA = 96;
const MIN_LUMA_INTENSITY_CUTOFF = 0.04;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 1e-6) {
    if (max === rn) {
      h = ((gn - bn) / delta) % 6;
    } else if (max === gn) {
      h = (bn - rn) / delta + 2;
    } else {
      h = (rn - gn) / delta + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }

  const s = max > 1e-6 ? delta / max : 0;
  return [h, s, max];
}

/**
 * Extracts a dominant vibrant ambient RGB accent and normalized intensity [0, 1]
 * from a tiny RGBA canvas pixel buffer (e.g. 16x16 or 24x24).
 */
export function extractAmbientGlowFromRgba(
  pixels: ArrayLike<number>,
  pixelCount?: number
): CardAmbientGlow | null {
  const count = pixelCount ?? Math.floor(pixels.length / 4);
  if (count <= 0 || pixels.length < count * 4) return null;

  const buckets: HueBucket[] = Array.from({ length: HUE_BUCKET_COUNT }, () => ({
    weight: 0,
    r: 0,
    g: 0,
    b: 0,
  }));

  let opaqueCount = 0;
  let sumLuminance = 0;
  let brightFractionWeight = 0;
  let totalWeight = 0;
  let avgR = 0;
  let avgG = 0;
  let avgB = 0;

  for (let i = 0; i < count; i++) {
    const offset = i * 4;
    const a = pixels[offset + 3];
    if (a < MIN_ALPHA) continue;

    const r = pixels[offset];
    const g = pixels[offset + 1];
    const b = pixels[offset + 2];
    const maxCh = Math.max(r, g, b);

    opaqueCount++;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    sumLuminance += lum;

    // Skip near-black margin/shadow pixels for hue selection so covers with dark framing
    // still expose their colorful center artwork accent.
    if (maxCh < 24) continue;

    const [h, s, v] = rgbToHsv(r, g, b);
    const vibrancyWeight = (0.22 + s * 1.9) * (0.2 + v * 0.8);
    totalWeight += vibrancyWeight;
    avgR += r * vibrancyWeight;
    avgG += g * vibrancyWeight;
    avgB += b * vibrancyWeight;

    if (v >= 0.55 || s >= 0.45) {
      brightFractionWeight += vibrancyWeight;
    }

    if (s >= 0.16 && v >= 0.18) {
      const idx = Math.floor(h / (360 / HUE_BUCKET_COUNT)) % HUE_BUCKET_COUNT;
      const bucket = buckets[idx];
      bucket.weight += vibrancyWeight * (1 + s * 0.65);
      bucket.r += r * vibrancyWeight * (1 + s * 0.65);
      bucket.g += g * vibrancyWeight * (1 + s * 0.65);
      bucket.b += b * vibrancyWeight * (1 + s * 0.65);
    }
  }

  if (opaqueCount === 0 || totalWeight <= 0) return null;

  let bestBucket: HueBucket | null = null;
  for (let i = 0; i < buckets.length; i++) {
    if (buckets[i].weight > 0 && (!bestBucket || buckets[i].weight > bestBucket.weight)) {
      bestBucket = buckets[i];
    }
  }

  const chosenR = clamp(
    Math.round(bestBucket ? bestBucket.r / bestBucket.weight : avgR / totalWeight),
    0,
    255
  );
  const chosenG = clamp(
    Math.round(bestBucket ? bestBucket.g / bestBucket.weight : avgG / totalWeight),
    0,
    255
  );
  const chosenB = clamp(
    Math.round(bestBucket ? bestBucket.b / bestBucket.weight : avgB / totalWeight),
    0,
    255
  );

  const [, accentSat, accentVal] = rgbToHsv(chosenR, chosenG, chosenB);
  const meanLum = sumLuminance / opaqueCount;
  const brightShare = clamp(brightFractionWeight / totalWeight, 0, 1);

  // Scale intensity gently with accent brightness & vibrancy plus overall cover luminosity:
  // - Bright vivid anime/yellow/neon covers reach ~0.78 - 1.0
  // - Crisp bright monochrome/pastel covers stay modest (~0.24 - 0.38)
  // - Dark/moody monochrome covers stay < 0.08 (practically disabled)
  const colorEnergy = accentSat * 0.52 + accentVal * 0.48;
  const coverPresence = clamp(meanLum * 1.15 + brightShare * 0.38, 0, 1);
  const rawIntensity =
    accentSat >= 0.22
      ? clamp((colorEnergy - 0.22) * 1.15 * (0.45 + coverPresence * 0.55), 0, 1)
      : clamp((meanLum - 0.42) * 0.55, 0, 0.38);

  const intensity = Number(clamp(rawIntensity, 0, 1).toFixed(3));
  if (intensity < MIN_LUMA_INTENSITY_CUTOFF) {
    return {
      rgb: `${chosenR}, ${chosenG}, ${chosenB}`,
      intensity: 0,
      r: chosenR,
      g: chosenG,
      b: chosenB,
    };
  }

  return {
    rgb: `${chosenR}, ${chosenG}, ${chosenB}`,
    intensity,
    r: chosenR,
    g: chosenG,
    b: chosenB,
  };
}

/**
 * Generates lightweight static CSS custom properties for card ambient shadow rendering.
 * Returns undefined when the cover is dark/understated so zero extra shadow CSS is emitted.
 */
export function buildCardGlowStyle(
  glow: CardAmbientGlow | null | undefined
): Record<string, string> | undefined {
  if (!glow || glow.intensity < MIN_LUMA_INTENSITY_CUTOFF) return undefined;
  const k = clamp(glow.intensity, 0, 1);
  return {
    '--card-glow-rgb': glow.rgb,
    '--card-glow-alpha': (0.045 + 0.195 * k).toFixed(3),
    '--card-glow-alpha-soft': (0.025 + 0.14 * k).toFixed(3),
    '--card-glow-alpha-hover': (0.075 + 0.265 * k).toFixed(3),
    '--card-glow-ring-alpha': (0.035 + 0.155 * k).toFixed(3),
  };
}

/**
 * Bounded in-memory LRU cache mapping artwork URLs to extracted ambient glow descriptors
 * (or null when extraction failed / yielded a tainted canvas).
 */
export class CardGlowCache {
  private readonly store = new Map<string, CardAmbientGlow | null>();
  private readonly maxEntries: number;

  constructor(maxEntries = 360) {
    this.maxEntries = Math.max(16, maxEntries);
  }

  get size(): number {
    return this.store.size;
  }

  has(url: string): boolean {
    return this.store.has(url);
  }

  get(url: string): CardAmbientGlow | null | undefined {
    if (!this.store.has(url)) return undefined;
    const value = this.store.get(url);
    this.store.delete(url);
    this.store.set(url, value ?? null);
    return value;
  }

  set(url: string, value: CardAmbientGlow | null): void {
    if (!url) return;
    if (this.store.has(url)) {
      this.store.delete(url);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(url, value);
  }

  /** Convenience helper exporting URL -> "r, g, b" snapshot for debugging/diagnostics. */
  toRgbMap(): Map<string, string> {
    const rgbMap = new Map<string, string>();
    for (const [key, value] of this.store) {
      if (value) rgbMap.set(key, value.rgb);
    }
    return rgbMap;
  }

  clear(): void {
    this.store.clear();
  }
}
