import React from 'react';
import { Minus, Music, Square, X } from 'lucide-react';
import { version } from '../../../package.json';

export default function TitleBar() {
  const platform = window.electronAPI?.platform;
  if (platform === 'linux') return null;

  const isMac = platform === 'darwin';
  const isWin = platform === 'win32';
  return (
    <div
      className={`flex items-center justify-between h-9 pr-4 bg-surface-container/70 backdrop-blur-xl flex-shrink-0 select-none z-50 ${isMac ? 'pl-24' : 'pl-4'}`}
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <div className="flex items-center gap-2.5">
        <span className="text-primary font-black text-xs tracking-wider flex items-center gap-1.5">
          <Music size={13} className="text-primary" aria-hidden="true" />
          <span className="bg-gradient-to-r from-primary to-tertiary bg-clip-text text-transparent font-extrabold">ArchiveTune</span>
        </span>
        <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary tracking-wide">
          v{version}
        </span>
      </div>

      {isWin && <div
        className="flex items-center gap-1"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <button
          onClick={() => window.electronAPI?.minimize()}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-all"
          title="Minimize"
        >
          <Minus size={13} />
        </button>
        <button
          onClick={() => window.electronAPI?.maximize()}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-all"
          title="Maximize"
        >
          <Square size={11} />
        </button>
        <button
          onClick={() => window.electronAPI?.close()}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-error/80 text-on-surface-variant hover:text-on-primary transition-all"
          title="Close"
        >
          <X size={13} />
        </button>
      </div>}
    </div>
  );
}
