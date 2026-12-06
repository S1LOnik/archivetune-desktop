import React, { useState, useRef, useEffect } from 'react';
import { Monitor, Smartphone, MonitorSpeaker, Wifi, ArrowRightLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useConnectStore } from '../store/connectStore';

interface ConnectDevicePopoverProps {
  placement?: 'top' | 'bottom';
  compact?: boolean;
}

export default function ConnectDevicePopover({
  placement = 'top',
  compact = false,
}: ConnectDevicePopoverProps) {
  const [open, setOpen] = useState(false);
  const [transferringId, setTransferringId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  const status = useConnectStore((s) => s.status);
  const devices = status?.devices ?? [];
  const activeDeviceId = status?.activeDeviceId ?? status?.deviceId ?? null;
  const localDeviceId = status?.deviceId ?? null;

  const remoteOnline = devices.some((d) => d.deviceId !== localDeviceId && d.isOnline);
  const isRemoteActive = Boolean(activeDeviceId && localDeviceId && activeDeviceId !== localDeviceId);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const handleTransfer = async (targetDeviceId: string) => {
    if (transferringId) return;
    setTransferringId(targetDeviceId);
    try {
      await window.electronAPI?.connect?.transferPlayback(targetDeviceId, true);
      setOpen(false);
    } finally {
      setTransferringId(null);
    }
  };

  const TriggerIcon = isRemoteActive ? Smartphone : MonitorSpeaker;

  return (
    <div ref={containerRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={`relative p-2 rounded-lg transition-colors ${
          isRemoteActive
            ? 'text-[#1DB954] bg-[#1DB954]/15 hover:bg-[#1DB954]/25'
            : remoteOnline
            ? 'text-primary hover:bg-surface-container-high'
            : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'
        }`}
        title="ArchiveTune Connect"
      >
        <TriggerIcon size={compact ? 16 : 18} />
        {remoteOnline && (
          <span
            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#1DB954] ring-2 ring-surface-container"
            title="Device online"
          />
        )}
      </button>

      {open && (
        <div
          className={`absolute right-0 z-50 w-72 rounded-2xl bg-surface-container-high border border-outline-variant/40 shadow-2xl p-3 space-y-2.5 ${
            placement === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'
          }`}
        >
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <Wifi size={15} className="text-[#1DB954]" />
              <span className="text-xs font-semibold text-on-surface tracking-wide">
                ArchiveTune Connect
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant">
              {status?.running ? `:${status.port}` : 'Offline'}
            </span>
          </div>

          <div className="space-y-1.5">
            {devices.map((dev) => {
              const isLocal = dev.deviceId === localDeviceId;
              const isActive = dev.deviceId === activeDeviceId;
              const DevIcon = dev.platform === 'desktop' ? Monitor : Smartphone;
              const transferLabel =
                dev.platform === 'desktop' ? 'Слушать на ПК' : 'Слушать на телефоне';

              return (
                <div
                  key={dev.deviceId}
                  className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition-colors ${
                    isActive
                      ? 'bg-[#1DB954]/10 border-[#1DB954]/40'
                      : 'bg-surface-container border-outline-variant/20'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <DevIcon
                      size={18}
                      className={isActive ? 'text-[#1DB954] shrink-0' : 'text-on-surface-variant shrink-0'}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-on-surface truncate">
                        {isLocal ? `Этот ПК (${dev.deviceName})` : dev.deviceName}
                      </p>
                      <p className="text-[10px] text-on-surface-variant flex items-center gap-1">
                        <span
                          className={`inline-block w-1.5 h-1.5 rounded-full ${
                            isActive ? 'bg-[#1DB954]' : 'bg-primary'
                          }`}
                        />
                        {isActive ? 'Активно' : 'Онлайн'}
                      </p>
                    </div>
                  </div>

                  {!isActive && (
                    <button
                      onClick={() => handleTransfer(dev.deviceId)}
                      disabled={transferringId === dev.deviceId}
                      className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1DB954] text-black text-[11px] font-semibold hover:brightness-110 transition-all disabled:opacity-50"
                    >
                      <ArrowRightLeft size={11} />
                      {transferLabel}
                    </button>
                  )}
                </div>
              );
            })}

            {!remoteOnline && (
              <div className="px-2.5 py-2 rounded-xl bg-surface-container/60 text-[11px] text-on-surface-variant space-y-1">
                <p>Телефон не подключён.</p>
                <button
                  onClick={() => {
                    setOpen(false);
                    navigate('/settings');
                  }}
                  className="text-primary hover:underline font-medium"
                >
                  Настроить Connect и PIN →
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
