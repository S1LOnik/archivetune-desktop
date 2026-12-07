import { useEffect, useState } from 'react';
import type { UpdateState } from '../../shared/desktopUpdater';

export function useDesktopUpdate() {
  const [state, setState] = useState<UpdateState>();

  useEffect(() => {
    const updater = window.electronAPI?.updater;
    if (!updater) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = updater.onState(next => {
      receivedUpdate = true;
      setState(next);
    });
    updater.getState().then(next => {
      if (active && !receivedUpdate) setState(next);
    }).catch(console.error);

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return state;
}
