import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { useDesktopUpdate } from '../lib/useDesktopUpdate';
import { useInterfaceMotion } from '../lib/useInterfaceMotion';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Home,
  Compass,
  Search,
  Library,
  Settings,
  Users,
  BarChart3,
  PlugZap,
  ListMusic,
  Sparkles,
  Download,
  PanelLeftClose,
} from 'lucide-react';
import { useAccountsStore, usePlayerStore, useUIStore } from '../store';
import { getEffectiveSidebarCollapsed } from '../../shared/desktopShellLayout';

const NAV_ITEMS = [
  { icon: Home, label: 'Home', path: '/home' },
  { icon: Compass, label: 'Explore', path: '/explore' },
  { icon: Search, label: 'Search', path: '/search' },
  { icon: Library, label: 'Library', path: '/library' },
  { icon: PlugZap, label: 'Integrations', path: '/integrations' },
  { icon: Users, label: 'Together', path: '/together' },
  { icon: BarChart3, label: 'Stats', path: '/stats' },
  { icon: Settings, label: 'Settings', path: '/settings' },
];

interface RailTooltipState {
  label: string;
  detail?: string;
  top: number;
  left: number;
}

export default function Sidebar() {
  const navigate = useNavigate();
  const update = useDesktopUpdate();
  const { hover, press, controlTransition } = useInterfaceMotion();
  const { pathname } = useLocation();
  const { spotifyConnected, ytmConnected, scConnected, together } = useAccountsStore();
  const queueLen = usePlayerStore((s) => s.queue.length);
  const {
    queueDrawerOpen,
    toggleQueueDrawer,
    sidebarCollapsed: sidebarCollapsedPref,
    sidebarAutoCollapsed,
    toggleSidebar,
  } = useUIStore();

  const collapsed = getEffectiveSidebarCollapsed(sidebarCollapsedPref, sidebarAutoCollapsed);
  const [tooltip, setTooltip] = useState<RailTooltipState | null>(null);

  useEffect(() => {
    if (!collapsed) {
      setTooltip(null);
    }
  }, [collapsed]);

  const showRailTooltip = useCallback(
    (e: React.SyntheticEvent<HTMLElement>, label: string, detail?: string) => {
      if (!collapsed) return;
      const rect = e.currentTarget.getBoundingClientRect();
      setTooltip({
        label,
        detail,
        top: rect.top + rect.height / 2,
        left: rect.right + 12,
      });
    },
    [collapsed]
  );

  const hideRailTooltip = useCallback(() => {
    setTooltip(null);
  }, []);

  const anyConnected = spotifyConnected || ytmConnected || scConnected;
  const connectedSummary = [
    spotifyConnected ? 'Spotify' : null,
    ytmConnected ? 'YouTube Music' : null,
    scConnected ? 'SoundCloud' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <aside
        data-collapsed={collapsed ? 'true' : 'false'}
        aria-label="Primary sidebar"
        className="app-sidebar shrink-0 flex flex-col select-none overflow-x-hidden"
      >
        {/* Brand + Collapse Header */}
        <div className="flex items-center justify-between gap-1 py-1 mb-2.5 min-h-[44px]">
          <button
            type="button"
            onClick={toggleSidebar}
            onMouseEnter={(e) =>
              showRailTooltip(
                e,
                'ArchiveTune',
                sidebarAutoCollapsed ? 'Click to expand sidebar' : 'Expand sidebar'
              )
            }
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e, 'ArchiveTune', 'Expand sidebar')}
            onBlur={hideRailTooltip}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="app-sidebar-compact-btn flex-1 min-w-0 flex items-center gap-2.5 pl-[10px] pr-2 py-1.5 rounded-[14px] border border-transparent hover:border-[var(--glass-edge)] hover:bg-surface-container-high/75 active:scale-[0.985] transition-all text-left"
          >
            <div className="w-8 h-8 shrink-0 rounded-xl bg-gradient-to-br from-primary/30 to-tertiary/20 text-primary flex items-center justify-center shadow-sm">
              <Sparkles size={17} aria-hidden="true" />
            </div>
            <span className="app-sidebar-label font-extrabold text-[15px] text-on-surface tracking-tight leading-tight">
              ArchiveTune
            </span>
          </button>

          <button
            type="button"
            onClick={toggleSidebar}
            aria-label="Collapse sidebar"
            aria-expanded={!collapsed}
            title="Collapse sidebar"
            className={`app-sidebar-compact-btn shrink-0 flex items-center justify-center rounded-xl text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/80 transition-all duration-200 ${
              collapsed
                ? 'w-0 h-7 opacity-0 pointer-events-none overflow-hidden'
                : 'w-7 h-7 opacity-100'
            }`}
          >
            <PanelLeftClose size={15} aria-hidden="true" />
          </button>
        </div>

        {/* Connected Account Quick Chips */}
        <button
          type="button"
          onClick={() => navigate('/integrations')}
          onMouseEnter={(e) =>
            showRailTooltip(
              e,
              'Music Connections',
              anyConnected ? connectedSummary : 'Not connected'
            )
          }
          onMouseLeave={hideRailTooltip}
          onFocus={(e) =>
            showRailTooltip(
              e,
              'Music Connections',
              anyConnected ? connectedSummary : 'Not connected'
            )
          }
          onBlur={hideRailTooltip}
          className="app-sidebar-compact-btn relative w-full h-9 mb-3 rounded-[14px] border border-[var(--glass-edge)] bg-surface-container-high/60 hover:bg-surface-container-highest/80 cursor-pointer transition-all shadow-sm overflow-hidden"
          aria-label="Music service connections"
        >
          {/* Expanded layout */}
          <span
            className={`absolute inset-0 px-2.5 flex items-center justify-between transition-opacity duration-200 ${
              collapsed ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            <span className="flex items-center gap-1 text-[10px] font-bold">
              <span
                className={`px-1.5 py-0.5 rounded-full transition-colors ${
                  spotifyConnected
                    ? 'bg-primary/20 text-on-surface'
                    : 'bg-surface-container text-on-surface-variant'
                }`}
              >
                SP
              </span>
              <span
                className={`px-1.5 py-0.5 rounded-full transition-colors ${
                  ytmConnected
                    ? 'bg-tertiary/20 text-on-surface'
                    : 'bg-surface-container text-on-surface-variant'
                }`}
              >
                YT
              </span>
              <span
                className={`px-1.5 py-0.5 rounded-full transition-colors ${
                  scConnected
                    ? 'bg-secondary/20 text-on-surface'
                    : 'bg-surface-container text-on-surface-variant'
                }`}
              >
                SC
              </span>
            </span>
            <span className="text-[11px] font-semibold text-on-surface-variant flex items-center gap-1 whitespace-nowrap">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  anyConnected ? 'bg-primary' : 'bg-outline'
                }`}
              />
              {anyConnected ? 'Connected' : 'Setup'}
            </span>
          </span>

          {/* Collapsed compact indicator dots */}
          <span
            className={`absolute inset-0 flex items-center justify-center gap-1.5 transition-opacity duration-200 ${
              collapsed ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
            aria-hidden="true"
          >
            <span
              className={`w-2 h-2 rounded-full transition-colors ${
                spotifyConnected ? 'bg-primary' : 'bg-on-surface-variant/45'
              }`}
            />
            <span
              className={`w-2 h-2 rounded-full transition-colors ${
                ytmConnected ? 'bg-tertiary' : 'bg-on-surface-variant/45'
              }`}
            />
            <span
              className={`w-2 h-2 rounded-full transition-colors ${
                scConnected ? 'bg-secondary' : 'bg-on-surface-variant/45'
              }`}
            />
          </span>
        </button>

        {/* Navigation */}
        <nav
          aria-label="Main navigation"
          className="flex-1 overflow-y-auto overflow-x-hidden space-y-1"
        >
          {NAV_ITEMS.map(({ icon: Icon, label, path }) => {
            const active =
              pathname === path ||
              (path === '/home' && (pathname === '/' || pathname === '')) ||
              (path === '/integrations' && pathname === '/spotify');
            const hasUpdate = path === '/settings' && Boolean(update?.available);
            const hasTogether = path === '/together' && together.role !== 'idle';

            return (
              <motion.button
                whileHover={hover}
                whileTap={press}
                transition={controlTransition}
                key={path}
                type="button"
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(path)}
                onMouseEnter={(e) =>
                  showRailTooltip(
                    e,
                    label,
                    hasUpdate && update?.release?.version
                      ? `Update ${update.release.version} ready`
                      : hasTogether
                        ? 'Session active'
                        : undefined
                  )
                }
                onMouseLeave={hideRailTooltip}
                onFocus={(e) => showRailTooltip(e, label)}
                onBlur={hideRailTooltip}
                className={`relative w-full flex items-center justify-between pl-[17px] pr-3 py-2.5 rounded-[14px] text-sm font-semibold transition-all duration-150 overflow-hidden ${
                  active
                    ? 'bg-primary/15 text-primary shadow-sm ring-1 ring-inset ring-primary/25'
                    : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/75'
                }`}
              >
                <span className="flex items-center gap-3.5 min-w-0">
                  <Icon
                    size={18}
                    strokeWidth={active ? 2.5 : 2}
                    className={`shrink-0 ${active ? 'text-primary' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="app-sidebar-label">{label}</span>
                </span>

                {!collapsed && hasUpdate && (
                  <span
                    className="rounded-full bg-primary/20 p-1.5 text-primary shrink-0"
                    title={`Update ${update?.release?.version} available`}
                    aria-label="Update available"
                  >
                    <Download size={13} aria-hidden="true" />
                  </span>
                )}
                {!collapsed && hasTogether && (
                  <span className="w-2 h-2 rounded-full bg-tertiary animate-pulse shrink-0" />
                )}

                {collapsed && hasUpdate && (
                  <span
                    className="absolute top-2 right-2.5 w-2 h-2 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
                {collapsed && hasTogether && (
                  <span
                    className="absolute top-2 right-2.5 w-2 h-2 rounded-full bg-tertiary animate-pulse"
                    aria-hidden="true"
                  />
                )}
              </motion.button>
            );
          })}
        </nav>

        {/* Bottom Desktop Quick Actions */}
        <div className="pt-3">
          <motion.button
            whileHover={hover}
            whileTap={press}
            transition={controlTransition}
            type="button"
            onClick={toggleQueueDrawer}
            onMouseEnter={(e) =>
              showRailTooltip(
                e,
                'Queue',
                `${queueLen} ${queueLen === 1 ? 'track' : 'tracks'}`
              )
            }
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e, 'Queue', `${queueLen} tracks`)}
            onBlur={hideRailTooltip}
            aria-label={`Queue (${queueLen} tracks)`}
            aria-expanded={queueDrawerOpen}
            className={`relative w-full flex items-center justify-between pl-[17px] pr-3 py-2.5 rounded-[14px] text-xs font-semibold transition-all shadow-sm overflow-hidden ${
              queueDrawerOpen
                ? 'bg-primary text-on-primary ring-1 ring-inset ring-primary/30'
                : 'bg-surface-container-high/80 text-on-surface hover:bg-surface-container-highest border border-[var(--glass-edge)]'
            }`}
          >
            <span className="flex items-center gap-3 min-w-0">
              <ListMusic size={18} className="shrink-0" aria-hidden="true" />
              <span className="app-sidebar-label">Queue</span>
            </span>
            <span
              className={`app-sidebar-label px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                queueDrawerOpen
                  ? 'bg-on-primary/20 text-on-primary'
                  : 'bg-surface-container-highest text-on-surface'
              }`}
            >
              {queueLen}
            </span>

            {collapsed && queueLen > 0 && (
              <span
                className={`absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold flex items-center justify-center ${
                  queueDrawerOpen
                    ? 'bg-on-primary text-primary'
                    : 'bg-primary/20 text-primary'
                }`}
                aria-hidden="true"
              >
                {queueLen > 99 ? '99+' : queueLen}
              </span>
            )}
          </motion.button>
        </div>
      </aside>

      {collapsed &&
        tooltip &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="tooltip"
            style={{ top: tooltip.top, left: tooltip.left }}
            className="fixed -translate-y-1/2 z-[120] pointer-events-none px-2.5 py-1.5 text-on-surface flex flex-col"
          >
            <span className="text-xs font-semibold leading-tight whitespace-nowrap">
              {tooltip.label}
            </span>
            {tooltip.detail && (
              <span className="text-[10px] text-on-surface-variant leading-tight mt-0.5 whitespace-nowrap">
                {tooltip.detail}
              </span>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
