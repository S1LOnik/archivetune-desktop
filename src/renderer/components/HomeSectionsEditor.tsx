import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Disc3,
  Flame,
  GripVertical,
  Heart,
  History,
  ListMusic,
  PlaySquare,
  Radio,
  RotateCcw,
  Smile,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  HOME_SECTION_MAP,
  type HomeDensity,
  type HomeSectionId,
} from '../lib/homeSections';
import { useUIStore } from '../store';

interface HomeSectionsEditorProps {
  className?: string;
  listClassName?: string;
}

const DENSITY_OPTIONS: { id: HomeDensity; label: string }[] = [
  { id: 'standard', label: 'Стандарт' },
  { id: 'compact', label: 'Компакт' },
  { id: 'gallery', label: 'Галерея' },
];

function renderSectionIcon(iconName: string) {
  const props = { size: 16, className: 'text-on-surface-variant flex-shrink-0' };
  switch (iconName) {
    case 'auto_awesome':
      return <Sparkles {...props} />;
    case 'bolt':
      return <Zap {...props} />;
    case 'hub':
      return <Radio {...props} />;
    case 'mood':
      return <Smile {...props} />;
    case 'flash_on':
      return <Flame {...props} />;
    case 'smart_display':
      return <PlaySquare {...props} />;
    case 'queue_music':
      return <ListMusic {...props} />;
    case 'library_music':
      return <Disc3 {...props} />;
    case 'trending_up':
      return <TrendingUp {...props} />;
    case 'history':
      return <History {...props} />;
    case 'favorite':
      return <Heart {...props} />;
    default:
      return <Sparkles {...props} />;
  }
}

export default function HomeSectionsEditor({
  className = '',
  listClassName = '',
}: HomeSectionsEditorProps) {
  const {
    homeLayout,
    toggleHomeSection,
    moveHomeSection,
    setHomeOrder,
    setHomeDensity,
    resetHomeLayout,
  } = useUIStore();

  const [draggedId, setDraggedId] = useState<HomeSectionId | null>(null);
  const [dragOverId, setDragOverId] = useState<HomeSectionId | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const { order, hidden, density } = homeLayout;
  const hiddenSet = new Set(hidden);

  const announce = (message: string) => {
    setAnnouncement(message);
  };

  const handleMove = (id: HomeSectionId, delta: -1 | 1) => {
    const idx = order.indexOf(id);
    const targetIdx = idx + delta;
    if (idx === -1 || targetIdx < 0 || targetIdx >= order.length) return;
    moveHomeSection(id, delta);
    const meta = HOME_SECTION_MAP[id];
    announce(`Секция «${meta?.label || id}» перемещена на позицию ${targetIdx + 1} из ${order.length}`);
  };

  const handleToggle = (id: HomeSectionId) => {
    const willShow = hiddenSet.has(id);
    toggleHomeSection(id);
    const meta = HOME_SECTION_MAP[id];
    announce(`Секция «${meta?.label || id}» ${willShow ? 'включена' : 'скрыта'}`);
  };

  const handleDrop = (targetId: HomeSectionId) => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    const nextOrder = [...order];
    const fromIndex = nextOrder.indexOf(draggedId);
    const toIndex = nextOrder.indexOf(targetId);
    if (fromIndex !== -1 && toIndex !== -1) {
      const [moved] = nextOrder.splice(fromIndex, 1);
      nextOrder.splice(toIndex, 0, moved);
      setHomeOrder(nextOrder);
      const meta = HOME_SECTION_MAP[draggedId];
      announce(`Секция «${meta?.label || draggedId}» перемещена на позицию ${toIndex + 1} из ${nextOrder.length}`);
    }
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, id: HomeSectionId) => {
    if (!e.altKey) return;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      handleMove(id, -1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      handleMove(id, 1);
    }
  };

  const handleDensityChange = (nextDensity: HomeDensity, label: string) => {
    setHomeDensity(nextDensity);
    announce(`Плотность главной: ${label}`);
  };

  const handleConfirmReset = () => {
    resetHomeLayout();
    setConfirmReset(false);
    announce('Порядок и видимость секций сброшены по умолчанию');
  };

  return (
    <div className={`flex flex-col gap-3 min-h-0 ${className}`}>
      {/* Header: 3-segment density control */}
      <div className="flex items-center justify-between gap-2 flex-shrink-0">
        <span className="text-xs font-semibold text-on-surface-variant">Плотность</span>
        <div
          role="group"
          aria-label="Плотность главной страницы"
          className="inline-flex items-center p-0.5 rounded-xl bg-surface-container border border-outline-variant/15"
        >
          {DENSITY_OPTIONS.map((opt) => {
            const active = density === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleDensityChange(opt.id, opt.label)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  active
                    ? 'bg-primary text-on-primary shadow-sm'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sections list */}
      <div
        role="list"
        aria-label="Секции главной страницы"
        className={`flex flex-col gap-1.5 pr-0.5 ${listClassName}`}
      >
        {order.map((id, index) => {
          const meta = HOME_SECTION_MAP[id];
          if (!meta) return null;
          const isHidden = hiddenSet.has(id);
          const isFirst = index === 0;
          const isLast = index === order.length - 1;
          const isDragOver = dragOverId === id && draggedId !== id;

          return (
            <div
              key={id}
              role="listitem"
              tabIndex={0}
              draggable
              onKeyDown={(e) => handleRowKeyDown(e, id)}
              onDragStart={(e) => {
                setDraggedId(id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', id);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverId !== id) setDragOverId(id);
              }}
              onDragLeave={() => {
                if (dragOverId === id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(id);
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDragOverId(null);
              }}
              className={`h-12 min-h-[48px] px-2.5 rounded-xl bg-surface-container hover:bg-surface-container-high border border-outline-variant/15 flex items-center gap-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                isHidden ? 'opacity-50' : ''
              } ${isDragOver ? 'border-t-2 border-t-primary' : ''}`}
            >
              <span
                aria-hidden="true"
                title="Перетащите или используйте Alt+↑/↓"
                className="cursor-grab active:cursor-grabbing text-on-surface-variant/70 hover:text-on-surface p-0.5 flex-shrink-0"
              >
                <GripVertical size={15} />
              </span>

              {renderSectionIcon(meta.icon)}

              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-on-surface truncate leading-tight">
                  {meta.label}
                </div>
                <div className="text-[11px] text-on-surface-variant truncate leading-tight">
                  {meta.sub}
                </div>
              </div>

              <div className="flex items-center gap-0.5 flex-shrink-0">
                <button
                  type="button"
                  disabled={isFirst}
                  onClick={() => handleMove(id, -1)}
                  title="Переместить выше (Alt+↑)"
                  aria-label={`Переместить «${meta.label}» выше`}
                  className="p-1 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest disabled:opacity-30 disabled:pointer-events-none transition-colors"
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  disabled={isLast}
                  onClick={() => handleMove(id, 1)}
                  title="Переместить ниже (Alt+↓)"
                  aria-label={`Переместить «${meta.label}» ниже`}
                  className="p-1 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest disabled:opacity-30 disabled:pointer-events-none transition-colors"
                >
                  <ArrowDown size={13} />
                </button>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={!isHidden}
                aria-label={`Показывать секцию «${meta.label}»`}
                onClick={() => handleToggle(id)}
                className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                  !isHidden ? 'bg-primary' : 'bg-surface-container-highest border border-outline-variant/25'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                    !isHidden
                      ? 'translate-x-[18px] bg-on-primary'
                      : 'translate-x-0.5 bg-on-surface-variant'
                  }`}
                />
              </button>
            </div>
          );
        })}
      </div>

      {/* Footer: Inline reset confirmation */}
      <div className="pt-2 border-t border-outline-variant/15 flex items-center justify-between gap-2 flex-shrink-0">
        {!confirmReset ? (
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-on-surface-variant hover:text-on-surface transition-colors py-1 px-2 rounded-lg hover:bg-surface-container-high"
          >
            <RotateCcw size={13} />
            Сбросить по умолчанию
          </button>
        ) : (
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-xs text-on-surface-variant">Сбросить порядок и секции?</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2.5 py-1 rounded-lg text-xs font-medium text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmReset}
                className="px-2.5 py-1 rounded-lg text-xs font-medium bg-primary text-on-primary hover:opacity-90 transition-opacity"
              >
                Сбросить
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Live region for screen readers */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
