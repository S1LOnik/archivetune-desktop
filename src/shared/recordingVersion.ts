const VERSION_MARKERS = {
  'anti-nightcore': /\banti\s*nightcore\b/,
  nightcore: /\bnightcore\b/,
  'sped up': /\b(?:sped|speed)\s*up\b/,
  slowed: /\bslowed\b/,
  reverb: /\breverb(?:ed)?\b/,
  remix: /\bremix(?:ed|es)?\b/,
  edit: /\bedit(?:ed|s)?\b/,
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

export function recordingVersionTokens(track: Recording): string[] {
  const metadata = `${track.title} ${track.artist}`.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const withoutAntiNightcore = metadata.replace(/\banti\s*nightcore\b/g, '');
  return Object.entries(VERSION_MARKERS).filter(([token, pattern]) =>
    pattern.test(token === 'nightcore' ? withoutAntiNightcore : metadata),
  ).map(([token]) => token);
}

export function canSwapRecording(track: Recording, candidate: Recording): boolean {
  const wanted = recordingVersionTokens(track);
  const offered = recordingVersionTokens(candidate);
  if (!wanted.length && !offered.length) return true;
  return wanted.join(',') === offered.join(',') &&
    Boolean(track.duration && Number.isFinite(track.duration) && track.duration > 0 &&
      candidate.duration && Number.isFinite(candidate.duration) && candidate.duration > 0 &&
      Math.abs(track.duration - candidate.duration) <= 2);
}
