import { useEffect, useState } from 'react';
import { useConnectStore, computeEffectivePositionMs } from '../store/connectStore';

export function useRemotePlayback() {
  const connectStatus = useConnectStore((s) => s.status);
  const [remotePosSec, setRemotePosSec] = useState(0);
  const localDeviceId = connectStatus?.deviceId ?? null;
  const activeDeviceId = connectStatus?.activeDeviceId ?? localDeviceId;
  const activeDevice = connectStatus?.devices.find((d) => d.deviceId === activeDeviceId);
  const isRemoteControl = Boolean(
    activeDeviceId && localDeviceId && activeDeviceId !== localDeviceId && activeDevice?.isOnline
  );
  const remoteState = isRemoteControl && activeDeviceId ? connectStatus?.states?.[activeDeviceId] : undefined;

  useEffect(() => {
    if (!isRemoteControl || !remoteState) return;
    const update = () => {
      setRemotePosSec(computeEffectivePositionMs(remoteState) / 1000);
    };
    update();
    if (!remoteState.isPlaying) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const syncVisibility = () => {
      clearInterval(timer);
      if (document.hidden) return;
      update();
      timer = setInterval(update, 250);
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, [isRemoteControl, remoteState]);

  return { localDeviceId, activeDeviceId, activeDevice, isRemoteControl, remoteState, remotePosSec, setRemotePosSec };
}
