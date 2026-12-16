export const SIDEBAR_EXPANDED_WIDTH = 240;
export const SIDEBAR_COLLAPSED_WIDTH = 72;
export const NOW_PLAYING_PANEL_WIDTH = 340;
export const QUEUE_DRAWER_WIDTH = 320;
export const MIN_CENTER_WIDTH = 580;

export type NowPlayingPanelIntent = 'auto' | 'open' | 'closed';

export interface DesktopShellLayoutState {
  containerWidth: number;
  sidebarCollapsedPref: boolean;
  sidebarAutoCollapsed: boolean;
  nowPlayingPanelIntent: NowPlayingPanelIntent;
  hasActiveTrack: boolean;
  isPlaying: boolean;
  queueDrawerOpen: boolean;
}

export interface DesktopShellLayoutResolution {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  nowPlayingPanelOpen: boolean;
  nowPlayingPanelSuppressedByWidth: boolean;
  nowPlayingPanelSuppressedByQueue: boolean;
  canFitWithExpandedSidebar: boolean;
  canFitWithCollapsedSidebar: boolean;
  canFitWithCurrentSidebar: boolean;
  centerWidth: number;
}

export interface NowPlayingToggleResult {
  state: DesktopShellLayoutState;
  outcome: 'opened' | 'opened-collapsed-sidebar' | 'closed' | 'insufficient-width' | 'no-track';
}

export function getEffectiveSidebarCollapsed(
  sidebarCollapsedPref: boolean,
  sidebarAutoCollapsed: boolean
): boolean {
  return sidebarCollapsedPref || sidebarAutoCollapsed;
}

export function getEffectiveSidebarWidth(
  sidebarCollapsedPref: boolean,
  sidebarAutoCollapsed: boolean
): number {
  return getEffectiveSidebarCollapsed(sidebarCollapsedPref, sidebarAutoCollapsed)
    ? SIDEBAR_COLLAPSED_WIDTH
    : SIDEBAR_EXPANDED_WIDTH;
}

export function canFitNowPlayingPanel(containerWidth: number, sidebarWidth: number): boolean {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return false;
  }
  return containerWidth - sidebarWidth - NOW_PLAYING_PANEL_WIDTH >= MIN_CENTER_WIDTH;
}

export function resolveShellLayout(state: DesktopShellLayoutState): DesktopShellLayoutResolution {
  const sidebarCollapsed = getEffectiveSidebarCollapsed(
    state.sidebarCollapsedPref,
    state.sidebarAutoCollapsed
  );
  const sidebarWidth = sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_EXPANDED_WIDTH;
  const canFitWithExpandedSidebar = canFitNowPlayingPanel(
    state.containerWidth,
    SIDEBAR_EXPANDED_WIDTH
  );
  const canFitWithCollapsedSidebar = canFitNowPlayingPanel(
    state.containerWidth,
    SIDEBAR_COLLAPSED_WIDTH
  );
  const canFitWithCurrentSidebar = canFitNowPlayingPanel(state.containerWidth, sidebarWidth);

  const wantsOpen = state.hasActiveTrack && state.nowPlayingPanelIntent === 'open';
  const suppressedByQueue = wantsOpen && state.queueDrawerOpen;
  const suppressedByWidth = wantsOpen && !suppressedByQueue && !canFitWithCurrentSidebar;
  const nowPlayingPanelOpen = wantsOpen && !suppressedByQueue && canFitWithCurrentSidebar;

  const rightDockWidth = state.queueDrawerOpen
    ? QUEUE_DRAWER_WIDTH
    : nowPlayingPanelOpen
      ? NOW_PLAYING_PANEL_WIDTH
      : 0;

  const centerWidth = Math.max(0, state.containerWidth - sidebarWidth - rightDockWidth);

  return {
    sidebarCollapsed,
    sidebarWidth,
    nowPlayingPanelOpen,
    nowPlayingPanelSuppressedByWidth: suppressedByWidth,
    nowPlayingPanelSuppressedByQueue: suppressedByQueue,
    canFitWithExpandedSidebar,
    canFitWithCollapsedSidebar,
    canFitWithCurrentSidebar,
    centerWidth,
  };
}

/**
 * Promotes 'auto' intent to 'open' when active playback begins and the current shell
 * has enough horizontal room to keep center content >= MIN_CENTER_WIDTH.
 */
export function applyPlaybackAutoOpen(
  state: DesktopShellLayoutState
): DesktopShellLayoutState {
  if (
    state.nowPlayingPanelIntent !== 'auto' ||
    !state.hasActiveTrack ||
    !state.isPlaying ||
    state.queueDrawerOpen
  ) {
    return state;
  }

  const sidebarWidth = getEffectiveSidebarWidth(
    state.sidebarCollapsedPref,
    state.sidebarAutoCollapsed
  );
  if (!canFitNowPlayingPanel(state.containerWidth, sidebarWidth)) {
    return state;
  }

  return {
    ...state,
    nowPlayingPanelIntent: 'open',
  };
}

/**
 * Reconciles transient sidebar auto-collapse and auto-open when container width changes.
 */
export function applyContainerResize(
  state: DesktopShellLayoutState,
  containerWidth: number
): DesktopShellLayoutState {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return state;
  }

  let next: DesktopShellLayoutState = {
    ...state,
    containerWidth,
  };

  if (
    next.sidebarAutoCollapsed &&
    canFitNowPlayingPanel(containerWidth, SIDEBAR_EXPANDED_WIDTH)
  ) {
    next = {
      ...next,
      sidebarAutoCollapsed: false,
    };
  }

  return applyPlaybackAutoOpen(next);
}

/**
 * Toggles the user's sidebar collapse state cleanly, clearing any transient auto-collapse.
 * If the sidebar becomes compact and playback is active with 'auto' intent, promotes auto-open.
 */
export function applySidebarToggle(
  state: DesktopShellLayoutState
): DesktopShellLayoutState {
  const currentlyCollapsed = getEffectiveSidebarCollapsed(
    state.sidebarCollapsedPref,
    state.sidebarAutoCollapsed
  );

  const next: DesktopShellLayoutState = {
    ...state,
    sidebarCollapsedPref: !currentlyCollapsed,
    sidebarAutoCollapsed: false,
  };

  return applyPlaybackAutoOpen(next);
}

/**
 * Toggles the right Now Playing panel from the player bar or panel header.
 * On medium-width windows where expanded sidebar + Now Playing panel would squish the
 * center content below MIN_CENTER_WIDTH, smartly auto-collapses the sidebar if that fits.
 */
export function applyNowPlayingPanelToggle(
  state: DesktopShellLayoutState
): NowPlayingToggleResult {
  const current = resolveShellLayout(state);

  if (current.nowPlayingPanelOpen) {
    return {
      state: {
        ...state,
        nowPlayingPanelIntent: 'closed',
        sidebarAutoCollapsed: false,
      },
      outcome: 'closed',
    };
  }

  if (!state.hasActiveTrack) {
    return {
      state,
      outcome: 'no-track',
    };
  }

  const currentSidebarWidth = getEffectiveSidebarWidth(
    state.sidebarCollapsedPref,
    state.sidebarAutoCollapsed
  );

  if (canFitNowPlayingPanel(state.containerWidth, currentSidebarWidth)) {
    return {
      state: {
        ...state,
        nowPlayingPanelIntent: 'open',
        queueDrawerOpen: false,
      },
      outcome: 'opened',
    };
  }

  if (
    !state.sidebarCollapsedPref &&
    canFitNowPlayingPanel(state.containerWidth, SIDEBAR_COLLAPSED_WIDTH)
  ) {
    return {
      state: {
        ...state,
        sidebarAutoCollapsed: true,
        nowPlayingPanelIntent: 'open',
        queueDrawerOpen: false,
      },
      outcome: 'opened-collapsed-sidebar',
    };
  }

  return {
    state,
    outcome: 'insufficient-width',
  };
}

export interface CenteredScrollTopParams {
  containerTop: number;
  containerHeight: number;
  containerScrollTop: number;
  containerScrollHeight: number;
  itemTop: number;
  itemHeight: number;
  biasRatio?: number;
}

/**
 * Computes the clamped `scrollTop` for a scrollable container so that `item`
 * sits at `biasRatio` (default 0.42, slightly above dead-center) within the viewport.
 */
export function computeCenteredScrollTop({
  containerTop,
  containerHeight,
  containerScrollTop,
  containerScrollHeight,
  itemTop,
  itemHeight,
  biasRatio = 0.42,
}: CenteredScrollTopParams): number {
  if (
    !Number.isFinite(containerTop) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(containerScrollTop) ||
    !Number.isFinite(containerScrollHeight) ||
    !Number.isFinite(itemTop) ||
    !Number.isFinite(itemHeight) ||
    containerHeight <= 0
  ) {
    return 0;
  }

  const ratio = Number.isFinite(biasRatio) ? biasRatio : 0.42;
  const maxScroll = Math.max(0, containerScrollHeight - containerHeight);
  const rawTarget =
    containerScrollTop + (itemTop - containerTop) + itemHeight / 2 - containerHeight * ratio;

  return Math.min(maxScroll, Math.max(0, rawTarget));
}
