export type LocalHotkeyAction =
  | 'playPause'
  | 'nextTrack'
  | 'prevTrack'
  | 'seekForward5'
  | 'seekBack5'
  | 'seekForward10'
  | 'seekBack10'
  | 'mute'
  | 'toggleQueue'
  | 'commandPalette'
  | 'likeCurrent'
  | 'toggleShuffle'
  | 'cycleRepeat';

export type GlobalHotkeyAction =
  | 'globalPlayPause'
  | 'globalNextTrack'
  | 'globalPrevTrack'
  | 'globalLikeCurrent';

export type HotkeyAction = LocalHotkeyAction | GlobalHotkeyAction;
export type LocalHotkeysMap = Record<LocalHotkeyAction, string>;
export type GlobalHotkeysMap = Record<GlobalHotkeyAction, string>;

export interface HotkeyDefinition {
  action: HotkeyAction;
  label: string;
  description: string;
  scope: 'local' | 'global';
  defaultBinding: string;
}

export const DEFAULT_LOCAL_HOTKEYS: LocalHotkeysMap = {
  playPause: 'Space',
  nextTrack: '',
  prevTrack: '',
  seekForward5: 'ArrowRight',
  seekBack5: 'ArrowLeft',
  seekForward10: 'L',
  seekBack10: 'J',
  mute: 'M',
  toggleQueue: 'Ctrl+Q',
  commandPalette: 'Ctrl+K',
  likeCurrent: '',
  toggleShuffle: '',
  cycleRepeat: '',
};

export const DEFAULT_GLOBAL_HOTKEYS: GlobalHotkeysMap = {
  globalPlayPause: 'MediaPlayPause',
  globalNextTrack: 'MediaNextTrack',
  globalPrevTrack: 'MediaPreviousTrack',
  globalLikeCurrent: '',
};

export const HOTKEY_DEFINITIONS: HotkeyDefinition[] = [
  { action: 'playPause', label: 'Play / Pause', description: 'Toggle playback', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.playPause },
  { action: 'nextTrack', label: 'Next Track', description: 'Skip to next song', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.nextTrack },
  { action: 'prevTrack', label: 'Previous Track', description: 'Go to previous song', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.prevTrack },
  { action: 'seekForward5', label: 'Seek +5s', description: 'Jump forward 5 seconds', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.seekForward5 },
  { action: 'seekBack5', label: 'Seek -5s', description: 'Jump back 5 seconds', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.seekBack5 },
  { action: 'seekForward10', label: 'Seek +10s', description: 'Jump forward 10 seconds', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.seekForward10 },
  { action: 'seekBack10', label: 'Seek -10s', description: 'Jump back 10 seconds', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.seekBack10 },
  { action: 'mute', label: 'Mute / Unmute', description: 'Toggle audio mute', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.mute },
  { action: 'toggleQueue', label: 'Toggle Queue', description: 'Open or close Up Next queue', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.toggleQueue },
  { action: 'commandPalette', label: 'Command Palette', description: 'Open quick search and commands', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.commandPalette },
  { action: 'likeCurrent', label: 'Like Current Track', description: 'Toggle favorite on active song', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.likeCurrent },
  { action: 'toggleShuffle', label: 'Toggle Shuffle', description: 'Enable or disable shuffle', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.toggleShuffle },
  { action: 'cycleRepeat', label: 'Cycle Repeat', description: 'Switch off / all / one repeat', scope: 'local', defaultBinding: DEFAULT_LOCAL_HOTKEYS.cycleRepeat },
  { action: 'globalPlayPause', label: 'Global Play / Pause', description: 'System-wide media toggle', scope: 'global', defaultBinding: DEFAULT_GLOBAL_HOTKEYS.globalPlayPause },
  { action: 'globalNextTrack', label: 'Global Next Track', description: 'System-wide next song', scope: 'global', defaultBinding: DEFAULT_GLOBAL_HOTKEYS.globalNextTrack },
  { action: 'globalPrevTrack', label: 'Global Previous Track', description: 'System-wide previous song', scope: 'global', defaultBinding: DEFAULT_GLOBAL_HOTKEYS.globalPrevTrack },
  { action: 'globalLikeCurrent', label: 'Global Like Track', description: 'System-wide like current song', scope: 'global', defaultBinding: DEFAULT_GLOBAL_HOTKEYS.globalLikeCurrent },
];

export function mergeLocalHotkeys(raw?: Partial<Record<string, string>>): LocalHotkeysMap {
  const out = { ...DEFAULT_LOCAL_HOTKEYS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(DEFAULT_LOCAL_HOTKEYS) as LocalHotkeyAction[]) {
    if (typeof raw[key] === 'string') out[key] = raw[key]!.trim();
  }
  return out;
}

export function mergeGlobalHotkeys(raw?: Partial<Record<string, string>>): GlobalHotkeysMap {
  const out = { ...DEFAULT_GLOBAL_HOTKEYS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(DEFAULT_GLOBAL_HOTKEYS) as GlobalHotkeyAction[]) {
    if (typeof raw[key] === 'string') out[key] = raw[key]!.trim();
  }
  return out;
}

function normalizeKeyToken(key: string, code?: string): string {
  if (!key && !code) return '';
  if (key === ' ' || key === 'Spacebar' || code === 'Space') return 'Space';
  if (key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta') return '';
  if (key.length === 1) return key.toUpperCase();
  if (code && /^Key[A-Z]$/.test(code)) return code.slice(3);
  if (code && /^Digit[0-9]$/.test(code)) return code.slice(5);
  const aliases: Record<string, string> = {
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    Escape: 'Escape',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    MediaPlayPause: 'MediaPlayPause',
    MediaTrackNext: 'MediaNextTrack',
    MediaNextTrack: 'MediaNextTrack',
    MediaTrackPrevious: 'MediaPreviousTrack',
    MediaPreviousTrack: 'MediaPreviousTrack',
    MediaStop: 'MediaStop',
    AudioVolumeMute: 'VolumeMute',
    AudioVolumeUp: 'VolumeUp',
    AudioVolumeDown: 'VolumeDown',
  };
  return aliases[key] ?? (/^F\d{1,2}$/i.test(key) ? key.toUpperCase() : key);
}

export function eventToCombo(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): string {
  const key = normalizeKeyToken(e.key, e.code);
  if (!key) return '';
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

function canonicalCombo(combo: string): string {
  if (!combo) return '';
  const rawParts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  if (!rawParts.length) return '';
  const mods = new Set<string>();
  let mainKey = '';
  for (const p of rawParts) {
    const low = p.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'commandorcontrol' || low === 'cmdorctrl' || low === 'meta' || low === 'cmd' || low === 'super') {
      mods.add('Ctrl');
    } else if (low === 'alt' || low === 'option') {
      mods.add('Alt');
    } else if (low === 'shift') {
      mods.add('Shift');
    } else {
      mainKey = normalizeKeyToken(p);
    }
  }
  if (!mainKey) return '';
  const ordered: string[] = [];
  if (mods.has('Ctrl')) ordered.push('Ctrl');
  if (mods.has('Alt')) ordered.push('Alt');
  if (mods.has('Shift')) ordered.push('Shift');
  ordered.push(mainKey);
  return ordered.join('+');
}

export function matchesHotkey(
  e: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  },
  binding?: string,
): boolean {
  if (!binding) return false;
  const expected = canonicalCombo(binding);
  if (!expected) return false;
  return eventToCombo(e) === expected;
}

export function toElectronAccelerator(combo: string): string {
  const canon = canonicalCombo(combo);
  if (!canon) return '';
  return canon
    .split('+')
    .map((part) => {
      if (part === 'Ctrl') return 'CommandOrControl';
      if (part === 'ArrowLeft') return 'Left';
      if (part === 'ArrowRight') return 'Right';
      if (part === 'ArrowUp') return 'Up';
      if (part === 'ArrowDown') return 'Down';
      return part;
    })
    .join('+');
}

export function formatHotkey(combo?: string): string {
  if (!combo) return '';
  return combo
    .split('+')
    .map((p) => {
      if (p === 'ArrowLeft') return '←';
      if (p === 'ArrowRight') return '→';
      if (p === 'ArrowUp') return '↑';
      if (p === 'ArrowDown') return '↓';
      if (p === 'MediaPlayPause') return 'Media Play/Pause';
      if (p === 'MediaNextTrack') return 'Media Next';
      if (p === 'MediaPreviousTrack') return 'Media Prev';
      if (p === 'Space') return 'Space';
      return p;
    })
    .join('+');
}

export function findHotkeyConflicts(
  bindings: Partial<Record<HotkeyAction, string>>,
): Map<HotkeyAction, HotkeyAction[]> {
  const byCombo = new Map<string, HotkeyAction[]>();
  for (const [action, raw] of Object.entries(bindings) as Array<[HotkeyAction, string | undefined]>) {
    const canon = canonicalCombo(raw || '');
    if (!canon) continue;
    const list = byCombo.get(canon);
    if (list) list.push(action);
    else byCombo.set(canon, [action]);
  }
  const conflicts = new Map<HotkeyAction, HotkeyAction[]>();
  for (const list of byCombo.values()) {
    if (list.length > 1) {
      for (const action of list) {
        conflicts.set(action, list.filter((a) => a !== action));
      }
    }
  }
  return conflicts;
}

type EditableElementLike = {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
};

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const el = target as EditableElementLike;
  if (typeof el.closest !== 'function') return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest('[contenteditable="true"], [role="textbox"]'));
}
