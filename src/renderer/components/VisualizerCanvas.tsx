import { resolveVisualizerColor } from '../lib/visualizerColor';
import React, { useEffect, useRef } from 'react';
import { usePlayerStore, useUIStore } from '../store';

type WasmVisualizerModule = typeof import('../lib/wasmVisualizer');

interface VisualizerCanvasProps {
  variant?: 'full' | 'mini';
  className?: string;
}

const FRAME_INTERVAL_MS = 1000 / 30 - 1; // ~30 fps cap (~33 ms)

interface BarGradientCache {
  ctx: CanvasRenderingContext2D | null;
  height: number;
  color: string;
  gradient: CanvasGradient | null;
}

export default function VisualizerCanvas({
  variant = 'full',
  className = '',
}: VisualizerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const visualizerEnabled = useUIStore((s) => s.visualizerEnabled);
  const visualizerMode = useUIStore((s) => s.visualizerMode);
  const seedColor = useUIStore((s) => s.seedColor);
  const active = visualizerEnabled && visualizerMode !== 'off';

  useEffect(() => {
    if (!active) return;

    let cancelled = false;
    let rafId = 0;
    let lastTs = 0;
    let colorDirty = true;
    let cachedColor = '';
    const barGradientCache: BarGradientCache = {
      ctx: null,
      height: 0,
      color: '',
      gradient: null,
    };
    const numBands = variant === 'mini' ? 16 : 48;
    let wasmMod: WasmVisualizerModule | null = null;

    const motionReduced = () =>
      document.documentElement.hasAttribute('data-reduced-motion') ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const shouldLoop = () =>
      !cancelled && !document.hidden && !motionReduced() && usePlayerStore.getState().isPlaying;

    const scheduleFrame = () => {
      if (!rafId && !cancelled && !document.hidden) {
        lastTs = 0;
        rafId = requestAnimationFrame(draw);
      }
    };

    const draw = (now: number) => {
      rafId = 0;
      if (cancelled || document.hidden) return;

      const elapsed = lastTs ? now - lastTs : FRAME_INTERVAL_MS;
      if (lastTs && elapsed < FRAME_INTERVAL_MS) {
        if (shouldLoop()) {
          rafId = requestAnimationFrame(draw);
        }
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, elapsed / 1000));
      lastTs = now;

      const canvas = canvasRef.current;
      if (canvas && wasmMod) {
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const w = Math.max(1, Math.floor(rect.width));
          const h = Math.max(1, Math.floor(rect.height));
          const targetW = Math.floor(w * dpr);
          const targetH = Math.floor(h * dpr);

          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
            colorDirty = true;
          }

          const ctx = canvas.getContext('2d');
          if (ctx) {
            if (colorDirty || !cachedColor) {
              cachedColor = resolveVisualizerColor(
                ctx,
                getComputedStyle(document.documentElement)
                  .getPropertyValue('--md-primary')
                  .trim() || seedColor
              );
              colorDirty = false;
            }

            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, w, h);

            const st = usePlayerStore.getState();
            const trackKey = st.currentTrack ? `${st.currentTrack.id}:${st.currentTrack.title}` : 'idle';
            const frame = wasmMod.stepWasmVisualizer(
              dt,
              st.isPlaying,
              st.position,
              st.volume,
              st.speed,
              wasmMod.hashTrackId(trackKey),
              numBands
            );

            if (frame) {
              if (variant === 'mini' || visualizerMode === 'bars') {
                drawBars(ctx, w, h, frame.bands, frame.peaks, cachedColor, variant === 'mini', barGradientCache);
              } else if (visualizerMode === 'wave') {
                drawWave(ctx, w, h, frame.waveform, frame.beat, cachedColor);
              } else if (visualizerMode === 'orb') {
                drawOrb(ctx, w, h, frame.bands, frame.bass, frame.beat, cachedColor);
              }
            }
          }
        }
      }

      if (shouldLoop()) {
        rafId = requestAnimationFrame(draw);
      }
    };

    const themeObserver = new MutationObserver(() => {
      colorDirty = true;
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-theme', 'class'],
    });

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        lastTs = 0;
      } else if (wasmMod) {
        scheduleFrame();
      }
    };

    const unsubscribePlayer = usePlayerStore.subscribe((state, prev) => {
      if (state.isPlaying !== prev.isPlaying && wasmMod) {
        if (state.isPlaying && !document.hidden) {
          scheduleFrame();
        } else if (!state.isPlaying && !rafId && !document.hidden) {
          scheduleFrame();
        }
      }
    });

    document.addEventListener('visibilitychange', onVisibilityChange);

    void import('../lib/wasmVisualizer')
      .then((mod) => {
        if (cancelled) return;
        wasmMod = mod;
        void mod.initWasmVisualizer(numBands);
        if (!document.hidden) {
          scheduleFrame();
        }
      })
      .catch(() => {
        // Ignore dynamic visualizer load failures cleanly
      });

    return () => {
      cancelled = true;
      themeObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsubscribePlayer();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [active, variant, visualizerMode, seedColor]);

  if (!active) {
    return null;
  }

  return (
    <canvas
      ref={canvasRef}
      className={`pointer-events-none ${className}`}
      aria-hidden="true"
    />
  );
}

function drawBars(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bands: Float32Array,
  peaks: Float32Array,
  color: string,
  compact: boolean,
  gradientCache: BarGradientCache
) {
  const n = bands.length;
  const gap = compact ? 2 : 3;
  const barW = Math.max(2, (w - gap * (n - 1)) / n);
  const radius = Math.min(3, barW / 2);

  if (
    !gradientCache.gradient ||
    gradientCache.ctx !== ctx ||
    gradientCache.height !== h ||
    gradientCache.color !== color
  ) {
    const grad = ctx.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, `color-mix(in srgb, ${color} 33%, transparent)`);
    grad.addColorStop(0.6, `color-mix(in srgb, ${color} 80%, transparent)`);
    grad.addColorStop(1, color);
    gradientCache.ctx = ctx;
    gradientCache.height = h;
    gradientCache.color = color;
    gradientCache.gradient = grad;
  }
  const grad = gradientCache.gradient;

  for (let i = 0; i < n; i++) {
    const val = bands[i];
    const barH = Math.max(compact ? 2 : 3, val * (h - (compact ? 2 : 6)));
    const x = i * (barW + gap);
    const y = h - barH;

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, [radius, radius, 0, 0]);
    ctx.fill();

    if (!compact) {
      const peakY = Math.max(1, h - peaks[i] * (h - 6) - 2);
      ctx.fillStyle = color;
      ctx.fillRect(x, peakY, barW, 2);
    }
  }
}

function drawWave(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  waveform: Float32Array,
  beat: number,
  color: string
) {
  const n = waveform.length;
  const midY = h / 2;
  const amp = (h * 0.42) * (1 + beat * 0.15);

  ctx.save();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 8 + beat * 8;

  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * w;
    const y = midY + waveform[i] * amp;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Subtle mirrored fill
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = color;
  ctx.lineTo(w, midY);
  ctx.lineTo(0, midY);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawOrb(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bands: Float32Array,
  bass: number,
  beat: number,
  color: string
) {
  const cx = w / 2;
  const cy = h / 2;
  const baseR = Math.min(w, h) * 0.24 * (1 + bass * 0.22 + beat * 0.1);
  const n = bands.length;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10 + beat * 10;

  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 2 - Math.PI / 2;
    const len = 3 + bands[i] * (Math.min(w, h) * 0.22);
    const x1 = cx + Math.cos(angle) * baseR;
    const y1 = cy + Math.sin(angle) * baseR;
    const x2 = cx + Math.cos(angle) * (baseR + len);
    const y2 = cy + Math.sin(angle) * (baseR + len);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  ctx.globalAlpha = 0.22 + beat * 0.25;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, baseR * 0.82, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
