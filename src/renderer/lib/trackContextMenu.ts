import type { MouseEvent } from 'react';
import { useUIStore, type Track } from '../store';

export function openTrackContextMenu(event: MouseEvent, track: Track): void {
  event.preventDefault();
  event.stopPropagation();
  const bounds = event.currentTarget.getBoundingClientRect();
  const fromKeyboard = event.clientX === 0 && event.clientY === 0;
  useUIStore.getState().setContextMenu({
    track,
    x: fromKeyboard ? bounds.left : event.clientX,
    y: fromKeyboard ? bounds.bottom : event.clientY,
  });
}
