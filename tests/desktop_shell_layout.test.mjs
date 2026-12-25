import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  MIN_CENTER_WIDTH,
  NOW_PLAYING_PANEL_WIDTH,
  QUEUE_DRAWER_WIDTH,
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_EXPANDED_WIDTH,
  applyContainerResize,
  applyNowPlayingPanelToggle,
  applyPlaybackAutoOpen,
  applySidebarToggle,
  canFitNowPlayingPanel,
  computeCenteredScrollTop,
  resolveShellLayout,
} from '../dist/shared/desktopShellLayout.js';

function makeState(overrides = {}) {
  return {
    containerWidth: 1400,
    sidebarCollapsedPref: false,
    sidebarAutoCollapsed: false,
    nowPlayingPanelIntent: 'auto',
    hasActiveTrack: true,
    isPlaying: false,
    queueDrawerOpen: false,
    ...overrides,
  };
}

describe('desktopShellLayout', () => {
  it('calculates exact width fit thresholds with MIN_CENTER_WIDTH protection', () => {
    const minExpandedWidth = SIDEBAR_EXPANDED_WIDTH + MIN_CENTER_WIDTH + NOW_PLAYING_PANEL_WIDTH;
    const minCollapsedWidth = SIDEBAR_COLLAPSED_WIDTH + MIN_CENTER_WIDTH + NOW_PLAYING_PANEL_WIDTH;

    assert.equal(minExpandedWidth, 1160);
    assert.equal(minCollapsedWidth, 992);

    assert.equal(canFitNowPlayingPanel(minExpandedWidth, SIDEBAR_EXPANDED_WIDTH), true);
    assert.equal(canFitNowPlayingPanel(minExpandedWidth - 1, SIDEBAR_EXPANDED_WIDTH), false);
    assert.equal(canFitNowPlayingPanel(minCollapsedWidth, SIDEBAR_COLLAPSED_WIDTH), true);
    assert.equal(canFitNowPlayingPanel(minCollapsedWidth - 1, SIDEBAR_COLLAPSED_WIDTH), false);
    assert.equal(canFitNowPlayingPanel(0, SIDEBAR_COLLAPSED_WIDTH), false);
  });

  it('auto-opens on active playback when wide enough and stays open when paused', () => {
    const idle = makeState({ isPlaying: false });
    assert.equal(resolveShellLayout(idle).nowPlayingPanelOpen, false);

    const playing = applyPlaybackAutoOpen({ ...idle, isPlaying: true });
    assert.equal(playing.nowPlayingPanelIntent, 'open');
    assert.equal(resolveShellLayout(playing).nowPlayingPanelOpen, true);

    const pausedAfterOpen = { ...playing, isPlaying: false };
    assert.equal(resolveShellLayout(pausedAfterOpen).nowPlayingPanelOpen, true);
  });

  it('does not auto-open if the user explicitly closed the panel', () => {
    const closed = makeState({ nowPlayingPanelIntent: 'closed', isPlaying: true });
    const afterPlayback = applyPlaybackAutoOpen(closed);
    assert.equal(afterPlayback.nowPlayingPanelIntent, 'closed');
    assert.equal(resolveShellLayout(afterPlayback).nowPlayingPanelOpen, false);
  });

  it('auto-hides on narrow resize without losing intent, and auto-restores when widened', () => {
    let state = applyPlaybackAutoOpen(makeState({ containerWidth: 1320, isPlaying: true }));
    assert.equal(resolveShellLayout(state).nowPlayingPanelOpen, true);

    // Narrow tiling (e.g. Hyprland half-screen ~900px): hides panel cleanly while preserving intent
    state = applyContainerResize(state, 900);
    let resolved = resolveShellLayout(state);
    assert.equal(state.nowPlayingPanelIntent, 'open');
    assert.equal(resolved.nowPlayingPanelOpen, false);
    assert.equal(resolved.nowPlayingPanelSuppressedByWidth, true);
    assert.equal(resolved.centerWidth, 900 - SIDEBAR_EXPANDED_WIDTH);

    // Widening back to 1220px restores the panel smoothly
    state = applyContainerResize(state, 1220);
    resolved = resolveShellLayout(state);
    assert.equal(resolved.nowPlayingPanelOpen, true);
    assert.equal(resolved.nowPlayingPanelSuppressedByWidth, false);
    assert.ok(resolved.centerWidth >= MIN_CENTER_WIDTH);
  });

  it('auto-collapses expanded sidebar when opening panel on medium width and restores on widen', () => {
    const medium = makeState({
      containerWidth: 1040,
      nowPlayingPanelIntent: 'closed',
      isPlaying: true,
    });

    const toggleResult = applyNowPlayingPanelToggle(medium);
    assert.equal(toggleResult.outcome, 'opened-collapsed-sidebar');
    assert.equal(toggleResult.state.sidebarAutoCollapsed, true);
    assert.equal(toggleResult.state.sidebarCollapsedPref, false);
    assert.equal(toggleResult.state.nowPlayingPanelIntent, 'open');

    const resolvedMedium = resolveShellLayout(toggleResult.state);
    assert.equal(resolvedMedium.sidebarCollapsed, true);
    assert.equal(resolvedMedium.sidebarWidth, SIDEBAR_COLLAPSED_WIDTH);
    assert.equal(resolvedMedium.nowPlayingPanelOpen, true);
    assert.equal(resolvedMedium.centerWidth, 1040 - SIDEBAR_COLLAPSED_WIDTH - NOW_PLAYING_PANEL_WIDTH);

    // Widening >= 1160 clears transient auto-collapse so expanded sidebar returns
    const widened = applyContainerResize(toggleResult.state, 1220);
    assert.equal(widened.sidebarAutoCollapsed, false);
    const resolvedWide = resolveShellLayout(widened);
    assert.equal(resolvedWide.sidebarCollapsed, false);
    assert.equal(resolvedWide.nowPlayingPanelOpen, true);
  });

  it('protects center width when manually expanding sidebar at medium width, and restores panel on re-collapse', () => {
    let state = makeState({
      containerWidth: 1040,
      sidebarCollapsedPref: true,
      nowPlayingPanelIntent: 'open',
      isPlaying: true,
    });
    assert.equal(resolveShellLayout(state).nowPlayingPanelOpen, true);

    // Expanding left sidebar at 1040px drops center below MIN_CENTER_WIDTH, so right panel auto-hides
    state = applySidebarToggle(state);
    assert.equal(state.sidebarCollapsedPref, false);
    let resolved = resolveShellLayout(state);
    assert.equal(resolved.sidebarCollapsed, false);
    assert.equal(resolved.nowPlayingPanelOpen, false);
    assert.equal(resolved.nowPlayingPanelSuppressedByWidth, true);

    // Collapsing left sidebar again restores the right panel cleanly
    state = applySidebarToggle(state);
    assert.equal(state.sidebarCollapsedPref, true);
    resolved = resolveShellLayout(state);
    assert.equal(resolved.nowPlayingPanelOpen, true);
  });

  it('refuses to open panel when too narrow even with collapsed sidebar', () => {
    const narrow = makeState({
      containerWidth: 880,
      nowPlayingPanelIntent: 'closed',
      isPlaying: true,
    });
    const result = applyNowPlayingPanelToggle(narrow);
    assert.equal(result.outcome, 'insufficient-width');
    assert.equal(result.state.nowPlayingPanelIntent, 'closed');
    assert.equal(result.state.sidebarAutoCollapsed, false);
  });

  it('yields cleanly to QueueDrawer without overlap and restores when QueueDrawer closes', () => {
    const base = makeState({
      containerWidth: 1400,
      nowPlayingPanelIntent: 'open',
      queueDrawerOpen: true,
    });

    const withQueue = resolveShellLayout(base);
    assert.equal(withQueue.nowPlayingPanelOpen, false);
    assert.equal(withQueue.nowPlayingPanelSuppressedByQueue, true);
    assert.equal(withQueue.centerWidth, 1400 - SIDEBAR_EXPANDED_WIDTH - QUEUE_DRAWER_WIDTH);

    // Toggling Now Playing closes QueueDrawer and opens Now Playing
    const toggled = applyNowPlayingPanelToggle(base);
    assert.equal(toggled.outcome, 'opened');
    assert.equal(toggled.state.queueDrawerOpen, false);
    assert.equal(resolveShellLayout(toggled.state).nowPlayingPanelOpen, true);
  });

  it('computes centered scrollTop with biasRatio and clamps to [0, maxScroll]', () => {
    // Default biasRatio = 0.42: item center at 320 (220 from containerTop 100),
    // target viewport offset = 400 * 0.42 = 168 => scrollTop = 220 - 168 = 52
    const biased = computeCenteredScrollTop({
      containerTop: 100,
      containerHeight: 400,
      containerScrollTop: 0,
      containerScrollHeight: 1200,
      itemTop: 300,
      itemHeight: 40,
    });
    assert.equal(Math.round(biased), 52);

    // Explicit biasRatio = 0.5 (dead center)
    const centered = computeCenteredScrollTop({
      containerTop: 100,
      containerHeight: 400,
      containerScrollTop: 150,
      containerScrollHeight: 1200,
      itemTop: 360,
      itemHeight: 40,
      biasRatio: 0.5,
    });
    // 150 + (360 - 100) + 20 - 200 = 230
    assert.equal(centered, 230);

    // Clamps to 0 when item is near the top
    const clampedTop = computeCenteredScrollTop({
      containerTop: 100,
      containerHeight: 400,
      containerScrollTop: 0,
      containerScrollHeight: 1200,
      itemTop: 120,
      itemHeight: 40,
    });
    assert.equal(clampedTop, 0);

    // Clamps to maxScroll (1200 - 400 = 800) when item is near the bottom
    const clampedBottom = computeCenteredScrollTop({
      containerTop: 100,
      containerHeight: 400,
      containerScrollTop: 700,
      containerScrollHeight: 1200,
      itemTop: 450,
      itemHeight: 40,
    });
    assert.equal(clampedBottom, 800);
  });
});
