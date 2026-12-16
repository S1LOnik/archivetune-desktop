import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Monitor,
  Smartphone,
  MonitorSpeaker,
  Wifi,
  ArrowRightLeft,
  QrCode,
  Copy,
  Check,
  Play,
  Pause,
  SkipForward,
  Maximize2,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useConnectStore } from '../store/connectStore';
import { useUIStore } from '../store';
import QrCodeSvg from './QrCodeSvg';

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
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [selectedIpIndex, setSelectedIpIndex] = useState(0);
  const [copiedUri, setCopiedUri] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverPos, setPopoverPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 0, left: 0, width: 320, maxHeight: 520 });
  const navigate = useNavigate();
  const setShowNowPlaying = useUIStore((s) => s.setShowNowPlaying);

  const status = useConnectStore((s) => s.status);
  const devices = status?.devices ?? [];
  const activeDeviceId = status?.activeDeviceId ?? status?.deviceId ?? null;
  const localDeviceId = status?.deviceId ?? null;

  const remoteOnline = devices.some((d) => d.deviceId !== localDeviceId && d.isOnline);
  const isRemoteActive = Boolean(activeDeviceId && localDeviceId && activeDeviceId !== localDeviceId);
  const activeRemoteState = isRemoteActive && activeDeviceId ? status?.states?.[activeDeviceId] : undefined;

  const addresses = status?.addresses ?? [];
  const safeIpIndex = selectedIpIndex < addresses.length ? selectedIpIndex : 0;
  const selectedAddr = addresses[safeIpIndex];
  const primaryIp = selectedAddr?.address ?? '127.0.0.1';
  const pairingUri = status
    ? `archivetune-connect://pair?host=${encodeURIComponent(primaryIp)}&port=${status.port}&pin=${status.pairingPin}&deviceId=${encodeURIComponent(status.deviceId)}&name=${encodeURIComponent(status.deviceName)}`
    : '';

  const handleCopyPairingUri = () => {
    if (!pairingUri) return;
    navigator.clipboard?.writeText(pairingUri).then(() => {
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 2000);
    }).catch(() => {});
  };

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const padding = 12;
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(320, Math.max(220, vw - padding * 2));
    const maxHeight = Math.max(200, vh - padding * 2);

    const triggerRect = trigger.getBoundingClientRect();
    const measuredHeight = popoverRef.current?.offsetHeight ?? 320;
    const effectiveHeight = Math.min(measuredHeight, maxHeight);

    const spaceAbove = triggerRect.top - padding - gap;
    const spaceBelow = vh - triggerRect.bottom - padding - gap;

    let top: number;
    if (placement === 'top') {
      if (spaceAbove >= effectiveHeight || spaceAbove >= spaceBelow) {
        top = triggerRect.top - gap - effectiveHeight;
      } else {
        top = triggerRect.bottom + gap;
      }
    } else {
      if (spaceBelow >= effectiveHeight || spaceBelow >= spaceAbove) {
        top = triggerRect.bottom + gap;
      } else {
        top = triggerRect.top - gap - effectiveHeight;
      }
    }

    top = Math.max(padding, Math.min(top, vh - effectiveHeight - padding));
    const left = Math.max(
      padding,
      Math.min(triggerRect.right - width, vw - width - padding),
    );

    setPopoverPos({ top, left, width, maxHeight });
  }, [placement]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const rafId = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, showQr, devices.length, deviceError, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleUnpair = async (deviceId: string) => {
    setDeviceError(null);
    try {
      const result = await window.electronAPI.connect.unpairDevice(deviceId);
      if (!result.ok) setDeviceError('Failed to unpair device');
    } catch {
      setDeviceError('Failed to unpair device');
    }
  };

  const handleTransfer = async (targetDeviceId: string) => {
    if (transferringId) return;
    setTransferringId(targetDeviceId);
    setDeviceError(null);
    try {
      const result = await window.electronAPI?.connect?.transferPlayback(targetDeviceId, true);
      if (result?.ok) {
        setOpen(false);
      } else {
        setDeviceError(result?.error ?? 'Failed to transfer playback');
      }
    } catch {
      setDeviceError('Failed to transfer playback');
    } finally {
      setTransferringId(null);
    }
  };

  const TriggerIcon = isRemoteActive ? Smartphone : MonitorSpeaker;

  const popoverContent = open ? (
    <div
      ref={popoverRef}
      style={{
        position: 'fixed',
        top: `${popoverPos.top}px`,
        left: `${popoverPos.left}px`,
        width: `${popoverPos.width}px`,
        maxHeight: `${popoverPos.maxHeight}px`,
        zIndex: 9999,
      }}
      className="z-[9999] overflow-y-auto rounded-2xl bg-surface-container-high border border-outline-variant/40 shadow-2xl p-3 space-y-2.5"
    >
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <Wifi size={15} className="text-[#1DB954]" />
              <span className="text-xs font-semibold text-on-surface tracking-wide">
                ArchiveTune Connect
              </span>
            </div>
            <div className="flex items-center gap-2">
              {pairingUri && (
                <button
                  onClick={() => setShowQr((v) => !v)}
                  className={`p-1 rounded-lg transition-colors ${
                    showQr ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                  }`}
                  title="Pair with QR Code & PIN"
                >
                  <QrCode size={13} />
                </button>
              )}
              <span className="text-[11px] text-on-surface-variant">
                {status?.running ? `:${status.port}` : 'Offline'}
              </span>
            </div>
          </div>

          <div className="max-h-[45vh] overflow-y-auto space-y-1.5">
            {devices.map((dev) => {
              const isLocal = dev.deviceId === localDeviceId;
              const isActive = dev.deviceId === activeDeviceId;
              const devState = status?.states?.[dev.deviceId];
              const DevIcon = dev.platform === 'desktop' ? Monitor : Smartphone;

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
                        {isLocal ? `This PC (${dev.deviceName})` : dev.deviceName}
                      </p>
                      <p className="text-[10px] text-on-surface-variant flex items-center gap-1 truncate">
                        <span
                          className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                            isActive ? 'bg-[#1DB954]' : dev.isOnline ? 'bg-primary' : 'bg-outline-variant'
                          }`}
                        />
                        {isActive
                          ? devState?.currentTrack
                            ? `${devState.isPlaying ? 'Playing' : 'Paused'}: ${devState.currentTrack.title}`
                            : 'Active'
                          : dev.isOnline ? 'Online' : 'Offline'}
                      </p>
                    </div>
                  </div>

                  {!isLocal && !dev.isOnline && status?.pairedDevices.some((d) => d.deviceId === dev.deviceId) && (
                    <button
                      type="button"
                      onClick={() => void handleUnpair(dev.deviceId)}
                      aria-label={`Unpair ${dev.deviceName}`}
                      title="Unpair device"
                      className="shrink-0 rounded-full p-1.5 text-on-surface-variant hover:bg-error/10 hover:text-error transition-colors"
                    >
                      <X size={14} />
                    </button>
                  )}
                  {!isActive && dev.isOnline && (
                    <button
                      onClick={() => handleTransfer(dev.deviceId)}
                      disabled={transferringId !== null}
                      aria-label={`Transfer playback to ${dev.deviceName}`}
                      className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1DB954] text-black text-[11px] font-semibold hover:brightness-110 transition-all disabled:opacity-50"
                    >
                      <ArrowRightLeft size={11} />
                      Transfer Here
                    </button>
                  )}
                </div>
              );
            })}
            {deviceError && <p role="alert" className="px-2 text-xs text-error">{deviceError}</p>}

            {/* Remote Quick Controls (works whether remote is playing or paused) */}
            {isRemoteActive && activeDeviceId && activeRemoteState?.currentTrack && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="flex items-center gap-2 min-w-0">
                  {activeRemoteState.currentTrack.thumbnailUrl && (
                    <img
                      src={activeRemoteState.currentTrack.thumbnailUrl}
                      alt=""
                      className="w-8 h-8 rounded-md object-cover shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-on-surface truncate">
                      {activeRemoteState.currentTrack.title}
                    </p>
                    <p className="text-[10px] text-on-surface-variant truncate">
                      {activeRemoteState.currentTrack.artist}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => window.electronAPI?.connect?.sendCommand(activeDeviceId, 'toggle_play')}
                    className="w-7 h-7 rounded-full bg-[#1DB954] text-black flex items-center justify-center hover:brightness-110"
                    title={activeRemoteState.isPlaying ? 'Pause' : 'Play'}
                  >
                    {activeRemoteState.isPlaying ? (
                      <Pause size={13} fill="currentColor" />
                    ) : (
                      <Play size={13} fill="currentColor" />
                    )}
                  </button>
                  <button
                    onClick={() => window.electronAPI?.connect?.sendCommand(activeDeviceId, 'next')}
                    className="w-7 h-7 rounded-full hover:bg-surface-container-highest text-on-surface-variant flex items-center justify-center"
                    title="Next"
                  >
                    <SkipForward size={13} />
                  </button>
                  <button
                    onClick={() => {
                      setOpen(false);
                      setShowNowPlaying(true);
                    }}
                    className="w-7 h-7 rounded-full hover:bg-surface-container-highest text-on-surface-variant flex items-center justify-center"
                    title="Open Now Playing & Lyrics"
                  >
                    <Maximize2 size={12} />
                  </button>
                </div>
              </div>
            )}

            {showQr && pairingUri && status && (
              <div className="p-2.5 rounded-xl bg-surface-container border border-outline-variant/20 flex flex-col items-center gap-2">
                <QrCodeSvg value={pairingUri} size={132} />
                <div className="flex items-center justify-between w-full text-[11px] gap-2">
                  <span className="text-on-surface-variant font-mono truncate">
                    {selectedAddr ? `${selectedAddr.iface}: ` : ''}
                    {primaryIp}:{status.port}
                  </span>
                  {addresses.length > 1 && (
                    <button
                      onClick={() => setSelectedIpIndex((i) => (i + 1) % addresses.length)}
                      className="text-primary hover:underline font-medium shrink-0"
                      title="Switch network interface"
                    >
                      Switch IP
                    </button>
                  )}
                </div>
                <div className="flex items-center justify-between w-full text-[11px]">
                  <span className="text-on-surface-variant font-mono">
                    PIN: <strong className="text-on-surface">{status.pairingPin}</strong>
                  </span>
                  <button
                    onClick={handleCopyPairingUri}
                    className="flex items-center gap-1 text-primary hover:underline font-medium"
                  >
                    {copiedUri ? <Check size={11} /> : <Copy size={11} />}
                    {copiedUri ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
              </div>
            )}

            {!remoteOnline && (
              <div className="px-2.5 py-2 rounded-xl bg-surface-container/60 text-[11px] text-on-surface-variant space-y-1">
                <p>Phone is not connected.</p>
                <div className="flex items-center justify-between">
                  <button
                    onClick={() => setShowQr((v) => !v)}
                    className="text-[#1DB954] hover:underline font-medium"
                  >
                    {showQr ? 'Hide QR' : 'Show QR & PIN'}
                  </button>
                  <button
                    onClick={() => {
                      setOpen(false);
                      navigate('/settings');
                    }}
                    className="text-primary hover:underline font-medium"
                  >
                    Settings →
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
  ) : null;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        onClick={() => {
          setDeviceError(null);
          setOpen((v) => !v);
        }}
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

      {popoverContent && createPortal(popoverContent, document.body)}
    </div>
  );
}
