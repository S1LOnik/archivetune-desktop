import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  buildCardGlowStyle,
  CardGlowCache,
  extractAmbientGlowFromRgba,
  type CardAmbientGlow,
} from '../../../shared/cardAmbientGlow';

const SAMPLE_SIZE = 20;
const BATCH_LIMIT = 4;

const glowCache = new CardGlowCache(400);
const inFlight = new Map<string, Promise<CardAmbientGlow | null>>();

interface QueueJob {
  url: string;
  resolve: (value: CardAmbientGlow | null) => void;
}

const pendingQueue: QueueJob[] = [];
let queueScheduled = false;
let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;

function getOffscreenContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!sharedCanvas) {
    sharedCanvas = document.createElement('canvas');
    sharedCanvas.width = SAMPLE_SIZE;
    sharedCanvas.height = SAMPLE_SIZE;
    sharedCtx = sharedCanvas.getContext('2d', { willReadFrequently: true });
  }
  return sharedCtx;
}

function scheduleIdleFlush(flush: () => void): void {
  if (queueScheduled) return;
  queueScheduled = true;

  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(flush, { timeout: 220 });
    return;
  }
  globalThis.setTimeout(flush, 16);
}

function sampleImagePixels(url: string): Promise<CardAmbientGlow | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const finish = (glow: CardAmbientGlow | null) => {
      glowCache.set(url, glow);
      resolve(glow);
    };

    img.onload = () => {
      try {
        const ctx = getOffscreenContext();
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const imageData = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        finish(extractAmbientGlowFromRgba(imageData.data, SAMPLE_SIZE * SAMPLE_SIZE));
      } catch {
        // SecurityError on CORS-tainted CDN artwork or decode failure: cache null silently.
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = url;
  });
}

function flushQueue(): void {
  queueScheduled = false;
  if (pendingQueue.length === 0) return;

  const batch = pendingQueue.splice(0, BATCH_LIMIT);
  for (const job of batch) {
    void sampleImagePixels(job.url).then(job.resolve);
  }

  if (pendingQueue.length > 0) {
    scheduleIdleFlush(flushQueue);
  }
}

export function getCachedCardGlow(url?: string): CardAmbientGlow | null | undefined {
  if (!url) return null;
  return glowCache.get(url);
}

/**
 * Extracts and caches a short-range ambient glow accent for a card thumbnail URL
 * on an idle-scheduled micro-batched 20x20 offscreen canvas.
 */
export function extractCardAmbientGlow(url?: string): Promise<CardAmbientGlow | null> {
  if (!url) return Promise.resolve(null);

  if (glowCache.has(url)) {
    return Promise.resolve(glowCache.get(url) ?? null);
  }

  const existing = inFlight.get(url);
  if (existing) return existing;

  const promise = new Promise<CardAmbientGlow | null>((resolve) => {
    pendingQueue.push({ url, resolve });
    scheduleIdleFlush(flushQueue);
  }).finally(() => {
    inFlight.delete(url);
  });

  inFlight.set(url, promise);
  return promise;
}

export function useCardAmbientGlow(url?: string): CardAmbientGlow | null {
  const [glow, setGlow] = useState<CardAmbientGlow | null>(() => {
    const cached = getCachedCardGlow(url);
    return cached ?? null;
  });

  useEffect(() => {
    if (!url) {
      setGlow(null);
      return;
    }

    const cached = getCachedCardGlow(url);
    if (cached !== undefined) {
      setGlow(cached);
      return;
    }

    let cancelled = false;
    setGlow(null);

    void extractCardAmbientGlow(url).then((result) => {
      if (!cancelled) {
        setGlow(result);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [url]);

  return glow;
}

export function useCardGlowStyle(url?: string): CSSProperties | undefined {
  const glow = useCardAmbientGlow(url);
  return useMemo(() => buildCardGlowStyle(glow) as CSSProperties | undefined, [glow]);
}
