const VERSION_WORDS = /\b(?:anti[\s-]*nightcore|nightcore|daycore|sped[\s-]*up|speed[\s-]*up|slowed(?:[\s-]*down)?|reverb(?:ed)?|remix(?:ed)?|edit(?:ed)?|lyrics?|audio|version|official|8[\s-]*d)\b/i;
const VERSION_PREFIX = /^(?:(?:anti[\s-]*nightcore|nightcore|daycore|sped[\s-]*up|speed[\s-]*up|slowed(?:[\s-]*down)?|reverb(?:ed)?|remix|edit|lyrics?|(?:official\s+)?audio|8[\s-]*d)\b[\s:|_+&–—-]*)+/i;
const VERSION_SUFFIX = /(?:[\s:|_+&–—-]+(?:(?:\d{2,3}%\s*)?(?:anti[\s-]*nightcore|nightcore|daycore|sped[\s-]*up|speed[\s-]*up|slowed(?:[\s-]*down)?|reverb(?:ed)?|remix(?:ed)?|edit(?:ed)?|lyrics?|(?:official\s+)?audio|8[\s-]*d))(?:\s+version)?)+$/i;

export function normalizeLyricsText(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function cleanLyricsArtist(raw: string): string {
  return raw.replace(/\s*(?:-\s*Topic|VEVO|\bOfficial|\band\s*\d+\s*more)$/i, '')
    .split(/,|&|\b(?:feat|ft)\.?\b/i)[0].trim() || raw.trim();
}

export function cleanLyricsTitle(raw: string): string {
  let title = raw.normalize('NFKC').trim();
  let previous: string;
  do {
    previous = title;
    title = title
      .replace(/\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g, tag =>
        VERSION_WORDS.test(tag) || /^[([{]\s*(?:from\s+["']|(?:feat|ft|with)\.)/i.test(tag) ? ' ' : tag)
      .replace(VERSION_PREFIX, '')
      // A separated suffix can contain the remixer's name.
      .replace(/\s+[-–—|:]\s+([^–—|:]+)$/, (suffix, tag: string) => VERSION_WORDS.test(tag) ? '' : suffix)
      .replace(VERSION_SUFFIX, '')
      .replace(/^[\s:|_+–—-]+|[\s:|_+–—-]+$/g, '')
      .replace(/\s{2,}/g, ' ');
  } while (title !== previous);
  return title || raw.trim();
}

export function lyricsSearchQueries(rawTitle: string, rawArtist: string): { title: string; artist: string; queries: string[] } {
  const artist = cleanLyricsArtist(rawArtist);
  let title = cleanLyricsTitle(rawTitle);
  const titleParts = title.split(/\s+[-–—]\s+/);
  if (titleParts.length > 1 && normalizeLyricsText(titleParts[0]) === normalizeLyricsText(artist)) {
    title = titleParts.slice(1).join(' - ');
  }
  return { title, artist, queries: [...new Set([artist && `${artist} ${title}`, title].filter(Boolean))] };
}

interface LyricsSearchResult {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string;
  plainLyrics?: string;
}

export function bestLyricsSearchResult(
  results: LyricsSearchResult[], title: string, artist: string, duration: number,
): LyricsSearchResult | undefined {
  const wantedTitle = normalizeLyricsText(title);
  const wantedArtist = normalizeLyricsText(artist);
  const durationGap = (item: LyricsSearchResult) =>
    duration > 0 && item.duration ? Math.abs(item.duration - duration) : Infinity;
  return results.filter(item => {
    if (!item || !(item.syncedLyrics || item.plainLyrics) || typeof item.trackName !== 'string') return false;
    if (item.artistName != null && typeof item.artistName !== 'string') return false;
    const candidateTitle = normalizeLyricsText(cleanLyricsTitle(item.trackName));
    const candidateArtist = normalizeLyricsText(cleanLyricsArtist(item.artistName || ''));
    return candidateTitle === wantedTitle && (!wantedArtist || candidateArtist === wantedArtist);
  }).sort((a, b) => Number(Boolean(b.syncedLyrics)) - Number(Boolean(a.syncedLyrics)) ||
    durationGap(a) - durationGap(b))[0];
}

// Archive aliases are deliberately narrower than free-text provider searches.
// Only remove complete edge tags, keeping subtitles and artist collaborations intact.
const ARCHIVE_TAG = /^(?:(?:anti[ -]?)?nightcore|daycore|(?:sped|speed)[ -]?up|slowed(?:[ -]down)?|reverb|remix|найткор|ускоренная|замедленная|ремикс)(?: (?:version|версия))?$/iu;

function archiveTag(value: string): boolean {
  return value.split(/\s*(?:\+|&|\band\b)\s*/i).every(part => ARCHIVE_TAG.test(part.trim()));
}

function stripArchiveTags(raw: string, artist = false): string {
  let value = raw.normalize('NFKC').replace(/[‐‑‒–—−]/g, '-').replace(/[’‘]/g, "'").trim();
  for (let i = 0; i < 6; i++) {
    const next = value
      .replace(/^[([{]([^()[\]{}]+)[)\]}]\s*[-:|]?\s*|\s*[-:|]?\s*[(\[{]([^()[\]{}]+)[)\]}]$/gu,
        (full, prefix, suffix) => archiveTag(prefix || suffix) ? '' : full)
      .replace(/^((?:anti-)?nightcore|daycore|sped[ -]?up|speed[ -]?up|slowed|remix|найткор)\s*[-:|]\s*/iu, '')
      .replace(/\s+[-:|]\s+([^-:|]+(?:-up)?)$/iu, (full, tag) => archiveTag(tag) ? '' : full)
      .replace(/\s+(?:nightcore|sped[ -]?up|speed[ -]?up|slowed|remix)$/i, tag => artist ? tag : '')
      .trim();
    if (value === next) break;
    value = next;
  }
  return value;
}

// The legacy shard hash drops all combining marks, including those distinguishing
// Cyrillic letters. Keep its wire format and check the actual spelling separately.
export function archiveSpelling(value: string): string {
  return value.normalize('NFKC').toLowerCase()
    .replace(/\p{Script=Latin}/gu, letter => letter.normalize('NFKD').replace(/\p{M}/gu, ''))
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function archiveLyricsMetadata(rawTitle: string, rawArtist: string) {
  const artist = stripArchiveTags(rawArtist.replace(/\s+-\s+Topic$/i, ''), true);
  let title = stripArchiveTags(rawTitle);
  const split = title.match(/^(.+?)\s+-\s+(.+)$/);
  if (split && archiveSpelling(split[1]) === archiveSpelling(artist)) title = split[2];
  if (!normalizeLyricsText(title) || !normalizeLyricsText(artist) || archiveTag(title) || archiveTag(artist)) return;
  return { title, artist };
}
