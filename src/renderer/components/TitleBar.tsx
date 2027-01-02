import React from 'react';
import { Minus, Music, Square, X } from 'lucide-react';
import { version } from '../../../package.json';

export default function TitleBar() {
  const platform = window.electronAPI?.platform;
  if (platform === 'linux') return null;

  const isMac = platform === 'darwin';
  return (
    <div
      className={`titlebar-drag flex items-center justify-between h-9 pr-4 bg-surface-container/70 backdrop-blur-xl flex-shrink-0 select-none z-50 ${isMac ? 'pl-24' : 'pl-4'}`}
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

      {!isMac && (
        <div className="titlebar-no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={() => window.electronAPI?.minimize()}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-all"
            title="Minimize"
            aria-label="Minimize"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={() => window.electronAPI?.maximize()}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-all"
            title="Maximize"
            aria-label="Maximize"
          >
            <Square size={11} />
          </button>
          <button
            type="button"
            onClick={() => window.electronAPI?.close()}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-error/80 text-on-surface-variant hover:text-on-primary transition-all"
            title="Close"
            aria-label="Close"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
