export type PlayerStyleId =
  | 'flamingo'
  | 'v8_immersive'
  | 'v10_expressive'
  | 'bitchord'
  | 'simpmusic'
  | 'spatialflow'
  | 'tiktok'
  | 'classic';

export interface PlayerStyleMeta {
  id: PlayerStyleId;
  label: string;
  badge: string;
  desc: string;
}

export const PLAYER_STYLES: ReadonlyArray<PlayerStyleMeta> = [
  {
    id: 'flamingo',
    label: 'Flamingo',
    badge: 'Apple Music',
    desc: 'Split layout, dynamic cover art, and karaoke glow',
  },
  {
    id: 'v8_immersive',
    label: 'V9 Immersive',
    badge: 'Full Canvas',
    desc: 'Fullscreen Motion Canvas with frosted dock',
  },
  {
    id: 'v10_expressive',
    label: 'V10 Expressive',
    badge: 'M3 Modern',
    desc: 'Centered Material 3 Expressive design',
  },
  {
    id: 'bitchord',
    label: 'BitChord',
    badge: 'Studio Deck',
    desc: 'High-contrast minimalist studio deck player',
  },
  {
    id: 'simpmusic',
    label: 'SimpMusic',
    badge: 'Dual Card',
    desc: 'Card-based layout with synced lyrics',
  },
  {
    id: 'spatialflow',
    label: 'SpatialFlow',
    badge: '3D Depth',
    desc: '3D album artwork and ambient lighting',
  },
  {
    id: 'tiktok',
    label: 'TikTok Rail',
    badge: 'Vertical 9:16',
    desc: 'Vertical fullscreen feed',
  },
  {
    id: 'classic',
    label: 'Classic',
    badge: 'Hi-Fi Split',
    desc: 'Classic ArchiveTune split vinyl view',
  },
];
