import React from 'react';
import { Sparkles, ArrowLeftRight, ShieldCheck, Disc3, AlertCircle, X } from 'lucide-react';
import { useUIStore } from '../store';

interface ToastContainerProps {
  hasMiniPlayer?: boolean;
  hasRemoteBanner?: boolean;
}

export default function ToastContainer({
  hasMiniPlayer = false,
  hasRemoteBanner = false,
}: ToastContainerProps) {
  const { toasts, dismissToast } = useUIStore();
  if (toasts.length === 0) return null;

  const getStyle = (kind: string) => {
    switch (kind) {
      case 'lossless':
        return {
          icon: <Sparkles size={16} className="text-tertiary" aria-hidden="true" />,
          surface: 'bg-surface-container-high/[0.94] border-tertiary/35 text-on-surface',
        };
      case 'switch':
        return {
          icon: <ArrowLeftRight size={16} className="text-secondary" aria-hidden="true" />,
          surface: 'bg-surface-container-high/[0.94] text-on-surface',
        };
      case 'sponsorblock':
        return {
          icon: <ShieldCheck size={16} className="text-primary" aria-hidden="true" />,
          surface: 'bg-surface-container-high/[0.94] text-on-surface',
        };
      case 'automix':
        return {
          icon: <Disc3 size={16} className="text-primary animate-spin" aria-hidden="true" />,
          surface: 'bg-surface-container-high/[0.94] text-on-surface',
        };
      case 'error':
        return {
          icon: <AlertCircle size={16} className="text-error" aria-hidden="true" />,
          surface: 'bg-surface-container-high/[0.96] border-error/45 text-error',
        };
      default:
        return {
          icon: <Sparkles size={16} className="text-primary" aria-hidden="true" />,
          surface: 'bg-surface-container-high/[0.94] text-on-surface',
        };
    }
  };

  const bottomOffsetClass = hasMiniPlayer
    ? hasRemoteBanner
      ? 'bottom-36'
      : 'bottom-28'
    : 'bottom-5';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed ${bottomOffsetClass} right-5 z-[120] flex flex-col gap-2 max-w-sm pointer-events-none`}
    >
      {toasts.map((t) => {
        const s = getStyle(t.kind);
        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-3 px-3.5 py-2.5 rounded-[14px] border border-[var(--glass-edge)] shadow-2xl backdrop-blur-xl text-xs font-medium transition-all ${s.surface}`}
          >
            <span className="flex-shrink-0">{s.icon}</span>
            <span className="flex-1 leading-snug">{t.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="Dismiss notification"
              className="opacity-60 hover:opacity-100 p-0.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
