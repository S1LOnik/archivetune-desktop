import React, { useEffect, useRef, useState } from 'react';
import { X, Activity, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useUIStore } from '../store';
import type { AcousticAuditResult } from '../types/electron';
import { formatAcousticAuditViewModel, type AcousticSpectrogram } from '../../shared/acousticAudit';

function Spectrogram({ spectrum }: { spectrum: AcousticSpectrogram }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { columns, rows, intensity, startSec, endSec, nyquistHz } = spectrum;

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const pixels = context.createImageData(columns, rows);
    for (let x = 0; x < columns; x++) {
      for (let y = 0; y < rows; y++) {
        const level = intensity[x * rows + (rows - 1 - y)] / 255;
        const i = (y * columns + x) * 4;
        pixels.data[i] = 18 + 237 * level ** 1.8;
        pixels.data[i + 1] = 12 + 218 * level ** 2.8;
        pixels.data[i + 2] = 37 + 135 * level;
        pixels.data[i + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
  }, [columns, rows, intensity]);

  return (
    <figure className="space-y-2 text-xs text-on-surface-variant">
      <figcaption className="flex flex-wrap justify-between gap-x-3">
        <span className="font-semibold text-on-surface">2D STFT spectrogram</span>
        <span>−90 to 0 dBFS</span>
      </figcaption>
      <div className="flex gap-2">
        <div className="flex flex-col items-end justify-between tabular-nums" aria-hidden="true">
          <span>{nyquistHz / 1000} kHz</span>
          <span>0 Hz</span>
        </div>
        <canvas
          ref={canvas}
          width={columns}
          height={rows}
          className="h-36 min-w-0 flex-1 rounded-lg [image-rendering:pixelated]"
          role="img"
          aria-label={`Spectrogram from ${startSec} to ${endSec.toFixed(1)} seconds, 0 to ${nyquistHz / 1000} kHz, brighter colors indicate higher levels`}
        />
      </div>
      <div className="flex justify-between pl-12 tabular-nums" aria-hidden="true">
        <span>{startSec} s</span>
        <span>{endSec.toFixed(1)} s</span>
      </div>
    </figure>
  );
}

export default function AcousticAuditModal() {
  const auditTarget = useUIStore(state => state.auditTarget);
  const setAuditTarget = useUIStore(state => state.setAuditTarget);
  const [result, setResult] = useState<AcousticAuditResult | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!auditTarget) return;
    let cancelled = false;
    setLoading(true);
    setResult(null);
    const auditFn = window.electronAPI?.player?.auditQuality;
    if (!auditFn) {
      setLoading(false);
      return;
    }
    auditFn(auditTarget.urlOrPath)
      .then((res) => {
        if (!cancelled) setResult(res ?? null);
      })
      .catch(() => {
        if (!cancelled) setResult(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [auditTarget]);

  if (!auditTarget) return null;

  const view = formatAcousticAuditViewModel(result);
  const isLosslessOk = view?.tone === 'lossless';
  const isFake = view?.tone === 'warning';

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
      onClick={() => setAuditTarget(null)}
    >
      <div
        className="w-full max-w-lg max-h-full overflow-y-auto bg-surface-container rounded-3xl shadow-2xl p-6 space-y-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="audit-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="audit-title" className="text-base font-bold text-on-surface flex items-center gap-2">
              <Activity size={18} className="text-primary" />
              Acoustic Quality Auditor (FFT 4096)
            </h2>
            <p className="text-xs text-on-surface-variant mt-0.5 truncate max-w-sm">
              {auditTarget.track?.title || 'Unknown Track'} — {auditTarget.track?.artist || 'Unknown Artist'}
            </p>
          </div>
          <button
            onClick={() => setAuditTarget(null)}
            className="p-1.5 rounded-xl hover:bg-surface-container-high text-on-surface-variant"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <div className="py-10 text-center text-sm text-on-surface-variant">
            Decoding PCM segment and calculating spectral cutoff...
          </div>
        ) : !view ? (
          <div className="py-8 text-center text-sm text-on-surface-variant">
            Failed to run FFT analysis on the active stream.
          </div>
        ) : (
          <div className="space-y-4">
            <div
              className={`p-4 rounded-2xl  flex items-center gap-3 ${
                isLosslessOk
                  ? 'bg-emerald-500/10  text-emerald-200'
                  : isFake
                  ? 'bg-amber-500/15  text-amber-200'
                  : 'bg-surface-container-high  text-on-surface'
              }`}
            >
              {isFake ? (
                <AlertTriangle size={22} className="text-amber-300 flex-shrink-0" />
              ) : (
                <ShieldCheck
                  size={22}
                  className={isLosslessOk ? 'text-emerald-300 flex-shrink-0' : 'text-primary flex-shrink-0'}
                />
              )}
              <div>
                <div className="text-sm font-bold">{view.verdictLabel}</div>
                <div className="text-xs opacity-90 mt-0.5">{view.summary}</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-2xl bg-surface-container-high">
                <div className="text-on-surface-variant">{view.codecOrStreamTitle}</div>
                <div className="text-sm font-bold text-on-surface mt-0.5">
                  {view.codecOrStreamValue}
                </div>
              </div>
              <div className="p-3 rounded-2xl bg-surface-container-high">
                <div className="text-on-surface-variant">Sample Rate / Nyquist</div>
                <div className="text-sm font-bold text-on-surface mt-0.5">
                  {view.sampleRateValue}
                </div>
              </div>
              <div className="p-3 rounded-2xl bg-surface-container-high">
                <div className="text-on-surface-variant">Spectral Cutoff</div>
                <div className="text-sm font-bold text-on-surface mt-0.5">
                  {view.cutoffValue}
                </div>
              </div>
              <div className="p-3 rounded-2xl bg-surface-container-high">
                <div className="text-on-surface-variant">{view.rollOffTitle}</div>
                <div className="text-sm font-bold text-on-surface mt-0.5">
                  {view.rollOffValue}
                </div>
              </div>
            </div>
            {result?.spectrogram && <Spectrogram spectrum={result.spectrogram} />}
          </div>
        )}
      </div>
    </div>
  );
}
