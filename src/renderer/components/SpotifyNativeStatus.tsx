import React, { useEffect, useState } from 'react';
import { Radio, CheckCircle2, AlertCircle, RefreshCw, Zap } from 'lucide-react';

export default function SpotifyNativeStatus({ onStatusChange }: { onStatusChange?: () => void } = {}) {
  const [state, setState] = useState<{
    enabled: boolean;
    connected: boolean;
    warmedUp?: boolean;
    needsLogin: boolean;
    lastError: string;
    bundled: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = async () => {
    try {
      const s = await window.electronAPI.spotify.nativeStatus();
      setState(s);
    } catch {
      setError('Native engine status unavailable');
    }
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);

  const handleConnect = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await window.electronAPI.spotify.nativeConnect();
      if (!result.ok) {
        setError(result.error || 'Failed to activate native audio stream');
      }
      await refresh();
      onStatusChange?.();
    } catch {
      setError('Native connection check failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    setError('');
    try {
      await window.electronAPI.spotify.nativeDisable();
      await refresh();
      onStatusChange?.();
    } finally {
      setBusy(false);
    }
  };

  const isEnabled = state?.enabled ?? false;

  const canVerify = !isEnabled || !state?.connected;

  return (
    <div className="p-4 rounded-[14px] bg-surface-container-high/[0.55] border border-[var(--glass-edge)] space-y-3 transition-all">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
            <Radio size={16} />
          </div>
          <div>
            <h4 className="text-xs font-bold text-on-surface flex items-center gap-2">
              Spotify Vorbis Engine (Rust librespot)
              {isEnabled && state?.connected ? (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold inline-flex items-center gap-1">
                  <CheckCircle2 size={10} /> Active
                </span>
              ) : (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-surface-container-highest text-on-surface-variant font-bold inline-flex items-center gap-1">
                  {isEnabled ? state?.needsLogin ? 'Sign in again' : state?.warmedUp ? 'Authorized' : 'Waiting for audio' : 'Disabled'}
                </span>
              )}
            </h4>
            <p className="text-[11px] text-on-surface-variant">
              Verify and Enable opens Spotify to authorize playback separately from library sign-in. Choose your Premium account. ArchiveTune checks a 320 kbps Vorbis track before enabling audio.
            </p>
          </div>
        </div>

        {isEnabled && canVerify && (
          <button disabled={busy} onClick={handleDisable} className="text-xs font-bold">Disable</button>
        )}
        <button
          disabled={busy || !state || (!isEnabled && !state.bundled)}
          onClick={canVerify ? handleConnect : handleDisable}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 disabled:opacity-50 ${
            isEnabled
              ? 'bg-surface-container-highest hover:bg-surface-container-high text-on-surface'
              : 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300'
          }`}
        >
          {busy ? (
            <>
              <RefreshCw size={12} className="animate-spin" />
              <span>Authorizing and checking audio…</span>
            </>
          ) : !canVerify ? (
            <span>Disable</span>
          ) : (
            <>
              <Zap size={12} />
              <span>Verify and Enable</span>
            </>
          )}
        </button>
      </div>

      {(error || state?.lastError || (state && !state.bundled)) && (
        <div className="p-2.5 rounded-xl bg-red-500/10 text-red-300 text-xs flex items-center gap-2">
          <AlertCircle size={14} className="shrink-0" />
          <span>{error || state?.lastError || 'The Rust Spotify engine is missing from this build.'}</span>
        </div>
      )}
    </div>
  );
}
