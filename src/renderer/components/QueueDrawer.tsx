import { INTERFACE_LOCALE } from '../lib/interfaceText';
import { useShallow } from 'zustand/react/shallow';
import React, { Suspense, lazy } from 'react';

const SonicTransitionDialog = lazy(() => import('./SonicTransitionDialog'));
import { AnimatePresence, motion } from 'framer-motion';
import { useInterfaceMotion } from '../lib/useInterfaceMotion';
import {
  X,
  Trash2,
  ArrowUp,
  ArrowDown,
  Disc3,
  ListMusic,
  Music,
  Save,
  Sparkles,
} from 'lucide-react';
import { useUIStore, usePlayerStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import { SmartImage } from './SmartImage';

export default function QueueDrawer() {
  const [sonicOpen, setSonicOpen] = React.useState(false);
  const { reducedMotion, panelTransition } = useInterfaceMotion();
  const { queueDrawerOpen, setQueueDrawerOpen, pushToast } = useUIStore();
  const {
    queue,
    queueIndex,
    currentTrack,
    automixPlan,
    smartDjAutomix,
    removeFromQueue,
    reorderQueue,
    clearQueue,
    savePlaylist,
  } = usePlayerStore(useShallow((state) => ({
    queue: state.queue,
    queueIndex: state.queueIndex,
    currentTrack: state.currentTrack,
    automixPlan: state.automixPlan,
    smartDjAutomix: state.smartDjAutomix,
    removeFromQueue: state.removeFromQueue,
    reorderQueue: state.reorderQueue,
    clearQueue: state.clearQueue,
    savePlaylist: state.savePlaylist,
  })));
  const { playFromQueue } = usePlayer();

  React.useEffect(() => {
    if (!queueDrawerOpen || sonicOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setQueueDrawerOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [queueDrawerOpen, sonicOpen, setQueueDrawerOpen]);

  const handleSaveAsPlaylist = () => {
    if (queue.length === 0) return;
    const name = `Queue from ${new Date().toLocaleDateString(INTERFACE_LOCALE)}`;
    savePlaylist({
      id: `local:queue:${Date.now()}`,
      name,
      source: 'local',
      tags: ['Queue', 'Mix'],
      trackCount: queue.length,
      tracks: [...queue],
      thumbnail: currentTrack?.thumbnail || queue[0]?.thumbnail,
      updatedAt: Date.now(),
    });
    pushToast(`Queue saved to playlist "${name}"`, 'info');
  };

  return (
    <AnimatePresence>
      {queueDrawerOpen && (
        <motion.aside
          key="queue"
          aria-label="Queue"
          initial={reducedMotion ? false : { opacity: 0, x: 28 }}
          animate={{ opacity: 1, x: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: 28 }}
          transition={{ ...panelTransition, opacity: { duration: reducedMotion ? 0 : 0.16 } }}
          className="queue-drawer w-80 flex-shrink-0 flex flex-col h-full overflow-clip"
        >
          <div className="px-4 py-3 flex items-center justify-between border-b border-[var(--glass-edge)]">
            <div className="flex items-center gap-2">
              <ListMusic size={17} className="text-primary" />
              <h3 className="text-sm font-bold text-on-surface">
                Queue ({queue.length})
              </h3>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleSaveAsPlaylist}
                title="Save queue as playlist"
                aria-label="Save queue as playlist"
                className="p-1.5 rounded-lg hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors"
              >
                <Save size={14} />
              </button>
              <button
                type="button"
                onClick={clearQueue}
                title="Clear queue"
                aria-label="Clear queue"
                className="p-1.5 rounded-lg hover:bg-surface-container-high text-on-surface-variant hover:text-error transition-colors"
              >
                <Trash2 size={14} />
              </button>
              <button
                type="button"
                aria-label="Close queue"
                onClick={() => setQueueDrawerOpen(false)}
                className="p-1.5 rounded-lg hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          <button type="button" onClick={() => setSonicOpen(true)}
            className="mx-3 mt-3 flex items-center justify-center gap-2 rounded-xl py-2 bg-primary/10 hover:bg-primary/20 border border-primary/25 transition-colors text-primary text-sm font-semibold">
            <Disc3 size={16} /> Build a DJ transition
          </button>
          {sonicOpen && (
            <Suspense fallback={null}>
              <SonicTransitionDialog close={() => setSonicOpen(false)} />
            </Suspense>
          )}

          {/* Live Smart DJ Automix Plan Card */}
          {smartDjAutomix && automixPlan && (
            <div className="mx-3 mt-3 p-3 rounded-2xl bg-primary/10 text-xs space-y-1">
              <div className="flex items-center justify-between font-bold text-primary">
                <span className="flex items-center gap-1.5">
                  <Disc3 size={14} /> Smart DJ AutoMix
                </span>
                <span>{Math.round(automixPlan.compatibilityScore * 100)}% compatibility</span>
              </div>
              <div className="text-[11px] text-on-surface flex items-center gap-1.5 flex-wrap">
                <span className="px-1.5 py-0.5 rounded bg-primary/20 font-semibold">
                  {automixPlan.style.replace('_', ' ')}
                </span>
                <span>{(automixPlan.fadeMs / 1000).toFixed(1)}s crossfade</span>
                {automixPlan.bassSwap && <span>• Bass Swap</span>}
                {automixPlan.filterSweep && <span>• LPF/HPF Ride</span>}
              </div>
              <p className="text-[10px] text-on-surface-variant leading-snug">{automixPlan.reason}</p>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {queue.length === 0 ? (
              <div className="py-12 text-center text-xs text-on-surface-variant">
                Queue is empty. Pick a track or start radio.
              </div>
            ) : (
              queue.map((track, idx) => {
                const isActive = idx === queueIndex;
                return (
                  <div
                    key={`${track.id}_${idx}`}
                    role="button"
                    tabIndex={0}
                    className={`group flex items-center gap-2.5 p-2 rounded-xl transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      isActive
                        ? 'bg-primary/15 ring-1 ring-inset ring-primary/25'
                        : 'hover:bg-surface-container-high'
                    }`}
                    onClick={() => void playFromQueue(queue, idx)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        void playFromQueue(queue, idx);
                      }
                    }}
                  >
                    <div className="w-9 h-9 rounded-lg overflow-hidden bg-surface-container-high flex-shrink-0">
                      <SmartImage
                        src={track.thumbnail}
                        alt=""
                        sizeHint={96}
                        wrapperClassName="w-full h-full"
                        className="w-full h-full object-cover"
                        fallback={
                          <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
                            <Music size={14} aria-hidden="true" />
                          </div>
                        }
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className={`text-xs font-semibold truncate ${
                          isActive ? 'text-primary' : 'text-on-surface'
                        }`}
                      >
                        {track.title}
                      </p>
                      <p className="text-[11px] text-on-surface-variant truncate">{track.artist}</p>
                    </div>
                    <div
                      className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 flex-shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => reorderQueue(idx, idx - 1)}
                        disabled={idx === 0}
                        aria-label="Move up"
                        title="Move up"
                        className="p-1.5 rounded-lg hover:bg-surface-container-highest transition-colors disabled:opacity-30"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => reorderQueue(idx, idx + 1)}
                        disabled={idx === queue.length - 1}
                        aria-label="Move down"
                        title="Move down"
                        className="p-1.5 rounded-lg hover:bg-surface-container-highest transition-colors disabled:opacity-30"
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromQueue(idx)}
                        aria-label="Remove from queue"
                        title="Remove from queue"
                        className="p-1.5 rounded-lg hover:bg-surface-container-highest text-error transition-colors"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {smartDjAutomix && queue[queueIndex + 1] && (
            <div className="px-3 py-2 text-[11px] text-on-surface-variant flex items-center gap-1.5">
              <Sparkles size={12} className="text-primary flex-shrink-0" />
              <span className="truncate">Up next: {queue[queueIndex + 1].title}</span>
            </div>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
