const VERSION_MARKERS = {
  'anti-nightcore': /\banti\s*nightcore\b/,
  nightcore: /\bnightcore\b/,
  'sped up': /\b(?:sped|speed)\s*up\b/,
  slowed: /\bslowed\b/,
  reverb: /\breverb(?:ed)?\b/,
  remix: /\bremix(?:ed|es)?\b/,
  'radio edit': /\bradio\s+edit\b/,
  edit: /\bedit(?:ed|s)?\b/,
  vip: /\bv\s*i\s*p\b/,
  extended: /\bextended\b/,
  pitched: /\bpitched\b/,
  chopped: /\bchopped\b/,
  screwed: /\bscrewed\b/,
  mashup: /\bmash\s*up\b/,
  bootleg: /\bbootleg\b/,
  flip: /\bflip\b/,
  '8d': /\b8\s*d\b/,
  live: /\blive\b/,
  acoustic: /\bacoustic\b/,
  cover: /\bcover\b/,
  instrumental: /\binstrumental\b/,
  karaoke: /\bkaraoke\b/,
  hardstyle: /\bhard\s*style\b/,
  phonk: /\bphonk\b/,
  'bass boosted': /\bbass\s*boost(?:ed)?\b/,
};

interface Recording {
  title: string;
  artist: string;
  duration?: number;
}

function normalizeVersionText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function recordingVersionTokens(track: Recording): string[] {
  const metadata = normalizeVersionText(`${track.title} ${track.artist}`);
  const ordinaryNightcore = metadata.replace(/\banti\s*nightcore\b/g, '');
  return Object.entries(VERSION_MARKERS).filter(([token, pattern]) => {
    if (token === 'nightcore') return pattern.test(ordinaryNightcore);
    if (token === 'edit') return pattern.test(metadata.replace(VERSION_MARKERS['radio edit'], ''));
    return pattern.test(metadata);
  }).map(([token]) => token);
}

function namedVersion(title: string): string {
  // Preserve named mixers, editors and live venues which title matching may strip.
  const parts = title.normalize('NFKC').split(/[()[\]]|\s[-–—]\s/).slice(1);
  return parts.map(normalizeVersionText)
    .filter(part => /\b(?:remix|edit|live|bootleg|flip)\b/.test(part))
    .map(part => part.replace(/\b(?:radio edit|remix|edit|live|bootleg|flip|version|mix|by)\b/g, ' ')
      .replace(/\s+/g, ' ').trim())
    .filter(Boolean).join(' ');
}

export function sameRecordingVersion(track: Recording, candidate: Recording): boolean {
  const wanted = recordingVersionTokens(track);
  const offered = recordingVersionTokens(candidate);
  return wanted.join(',') === offered.join(',') && namedVersion(track.title) === namedVersion(candidate.title);
}

export function antiRemixGuard(track: Recording, candidate: Recording): boolean {
  const duration = track.duration ?? 0;
  const candidateDuration = candidate.duration ?? 0;
  return sameRecordingVersion(track, candidate) &&
    Number.isFinite(duration) && duration > 0 &&
    Number.isFinite(candidateDuration) && candidateDuration > 0 &&
    Math.abs(duration - candidateDuration) <= 2;
}

export const canSwapRecording = antiRemixGuard;

export function normalizeIsrc(value?: string): string | undefined {
  const isrc = typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : '';
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ? isrc : undefined;
}
