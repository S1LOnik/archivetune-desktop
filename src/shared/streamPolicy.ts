export type QualityMode = 'provider' | 'max' | 'auto';
export const tierNames = {
  hires: 'Hi-Res FLAC · 24-bit', cd: 'CD FLAC · 16-bit',
  high: 'High Lossy · 320k', saver: 'Data Saver · 128–160k',
};
export type Tier = keyof typeof tierNames;
export interface StreamPreferences {
  qualityMode: QualityMode;
  mirrorEnabled: boolean;
  mirrorUrl: string;
}
export const streamDefaults: StreamPreferences = {
  qualityMode: 'provider', mirrorEnabled: false, mirrorUrl: 'http://192.168.178.53:8090',
};
export interface NetworkStatus extends StreamPreferences {
  tier: Tier;
  mbps: number | null;
  rtt: number | null;
}

// A mirror is an origin on a trusted private network, never a path or a redirect.
export function mirrorOrigin(input: string): string | undefined {
  if (!/^https?:\/\/[\d.]+(?::\d+)?\/?$/.test(input)) return;
  try {
    const url = new URL(input);
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(url.hostname)) return url.origin;
  } catch { /* Invalid address */ }
}
