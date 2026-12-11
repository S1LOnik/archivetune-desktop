export type DownloadFormat = 'original' | 'mp3' | 'flac' | 'opus';

export interface DownloadedAudio {
  actualSource: string;
  qualityLabel: string;
  savedFormat: string;
  lossless: boolean;
}

export function downloadAudioLabel(audio: DownloadedAudio): string {
  return `${audio.qualityLabel} · Saved as ${audio.savedFormat}`;
}
