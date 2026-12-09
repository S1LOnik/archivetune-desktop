import React, { useEffect, useState } from 'react';
import { X, Activity, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useUIStore } from '../store';
import type { AcousticAuditResult } from '../types/electron';
import { formatAcousticAuditViewModel } from '../../shared/acousticAudit';

export default function AcousticAuditModal() {
  const { auditTarget, setAuditTarget } = useUIStore();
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
        className="w-full max-w-lg bg-surface-container   rounded-3xl shadow-2xl p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-on-surface flex items-center gap-2">
              <Activity size={18} className="text-primary" />
              Acoustic Quality Auditor (FFT 4096)
            </h2>
            <p className="text-xs text-on-surface-variant mt-0.5 truncate max-w-sm">
              {auditTarget.track?.title || 'Неизвестный трек'} — {auditTarget.track?.artist || 'Неизвестный исполнитель'}
            </p>
          </div>
          <button
            onClick={() => setAuditTarget(null)}
            className="p-1.5 rounded-xl hover:bg-surface-container-high text-on-surface-variant"
            aria-label="Закрыть"
          >
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <div className="py-10 text-center text-sm text-on-surface-variant">
            Декодирование PCM сегмента и расчёт спектрального cutoff...
          </div>
        ) : !view ? (
          <div className="py-8 text-center text-sm text-on-surface-variant">
            Не удалось выполнить FFT-анализ активного потока.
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
                <div className="text-on-surface-variant">Спектральный Cutoff</div>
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
          </div>
        )}
      </div>
    </div>
  );
}
