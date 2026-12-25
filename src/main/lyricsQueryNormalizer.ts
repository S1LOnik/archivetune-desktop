import {
  cleanLyricsArtist,
  cleanLyricsTitle,
  lyricsSearchQueries,
  normalizeLyricsText,
} from '../shared/lyricsSearch';
import { detectTempoVariantMetadata } from '../shared/lyricsTempoSync';

export type TempoVariantDirection = 'sped_up' | 'slowed' | 'none';

export type LyricsQueryCandidateReason =
  | 'primary'
  | 'extracted'
  | 'extracted_swapped'
  | 'cleaned'
  | 'title_only';

export interface LyricsQueryCandidate {
  title: string;
  artist: string;
  reason: LyricsQueryCandidateReason;
}

export interface NormalizedLyricsQueryPlan {
  isVariant: boolean;
  isMessyUpload: boolean;
  direction: TempoVariantDirection;
  hasSuspiciousArtist: boolean;
  candidates: LyricsQueryCandidate[];
}

export interface LRCLibCandidateLike {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string;
  plainLyrics?: string;
}

const DECORATIVE_SYMBOLS_RE = /[♫♪♬♩🎵🎶🎧▶►★☆✦✧❖✿❀♡♥⚡🔥✨•]+/gu;
const CJK_BRACKETS_RE = /【([^】]*)】|「([^」]*)」|『([^』]*)』|《([^》]*)》|〖([^〗]*)〗|〔([^〕]*)〕/g;

const VARIANT_PREFIX_RE =
  /^(?:[♫♪♬♩🎵🎶🎧▶►★☆✦✧❖✿❀♡♥⚡🔥✨\s]*)(?:(?:[\[({【「『《〖〔]\s*)?(?:anti[\s_-]*nightcore|nightcore|daycore|sped[\s_-]*up|speed[\s_-]*up|slowed(?:\s*(?:\+|&|and)?\s*reverb|\s+down)?|hands\s*up|bass\s*boosted|8d(?:\s*audio)?)\s*(?:[\])}】」』》〗〕])?[\s:|_+&–—−-]+)/i;

const NOISE_WORDS_RE =
  /\b(?:anti[\s_-]*nightcore|nightcore|daycore|sped[\s_-]*up|speed[\s_-]*up|slowed(?:\s*(?:\+|&|and)?\s*reverb|\s+down)?|reverb(?:ed)?|remix(?:ed)?|edit(?:ed)?|radio\s*edit|extended(?:\s*mix)?|hands\s*up(?:\s*edition)?|club\s*(?:mix|edit|version)|bootleg|flip|mashup|vip|edition|version|mix|lyrics?|lyric\s*video|with\s*lyrics|w\/\s*lyrics|official(?:\s*(?:audio|video|music\s*video|lyric\s*video))?|music\s*video|audio|mv|m\/v|hd|hq|4k|1080p|8d(?:\s*audio)?|3d(?:\s*audio)?|bass\s*boosted|pitched|amv|sub\s*espa[ñn]ol|eng\s*sub|subtitled|explicit|clean|remaster(?:ed)?|bonus\s*track)\b/i;

const EDGE_NOISE_PREFIX_RE =
  /^(?:(?:anti[\s_-]*nightcore|nightcore|daycore|sped[\s_-]*up|speed[\s_-]*up|slowed(?:\s*(?:\+|&|and)?\s*reverb|\s+down)?|reverb(?:ed)?|remix|edit|lyrics?|(?:official\s+)?(?:audio|video|mv)|hands\s*up|8d(?:\s*audio)?|bass\s*boosted)\b[\s:|_+&–—−-]*)+/i;

const EDGE_NOISE_SUFFIX_RE =
  /(?:[\s:|_+&–—−-]+(?:(?:\d{2,3}%\s*)?(?:anti[\s_-]*nightcore|nightcore|daycore|sped[\s_-]*up|speed[\s_-]*up|slowed(?:\s*(?:\+|&|and)?\s*reverb|\s+down)?|reverb(?:ed)?|remix(?:ed)?|edit(?:ed)?|lyrics?|(?:official\s+)?(?:audio|video|mv)|hands\s*up(?:\s*edition)?|8d(?:\s*audio)?|bass\s*boosted))(?:\s+(?:version|edition|mix))?)+$/i;

const SPEED_MULTIPLIER_TAG_RE =
  /^(?:\d+(?:\.\d+)?x|x\d+(?:\.\d+)?|[+-]?\d{1,3}%\s*(?:speed|pitch)?)$/i;

const SUSPICIOUS_ARTIST_RE =
  /^(?:unknown(?:\s+artist)?|various(?:\s+artists)?|v\.?\s*a\.?|n\/a|none|null|undefined|artist|youtube|yt)$/i;

const UPLOADER_CHANNEL_RE =
  /(?:nightcore|daycore|\b(?:sped|speed)[\s_-]*up\b|\bslowed\b|\b(?:official\s*)?(?:lyrics?|music)\s*(?:channel|videos?|hub|world|zone|tv)\b|\b(?:reuploads?|uploads?|bass\s*boosted|8d\s*(?:audio|tunes|music))\b)/i;

const NON_ARTIST_PAREN_RE =
  /^(?:(?:part|pt\.?)\s*[ivx\d]+|(?:from|ost|op|ed|opening|ending)\b|(?:feat|ft|with|prod)\.?\b|\d{4}|2k\d{2}|(?:intro|outro|interlude|skit|demo|bonus|reprise|acoustic|live|instrumental|karaoke|explicit|clean|remaster(?:ed)?|mono|stereo|deluxe|standard|single|album|ep)\b)/i;

const FEAT_PAREN_RE = /^(?:feat|ft|with)\.?\s+(.+)$/i;
const TRAILING_REWORK_YEAR_RE = /\s+(?:2k\d{2}|20[12]\d)$/i;
const DASH_SPLIT_RE = /\s+[-–—−]\s+/;
const PIPE_SPLIT_RE = /\s*\|\s*/;

/**
 * Returns true when an artist string is missing, generic ("Unknown Artist"),
 * or clearly represents a YouTube Nightcore/Sped-Up/Lyrics upload channel.
 */
export function isSuspiciousUploaderArtist(rawArtist: string): boolean {
  const trimmed = cleanLyricsArtist(rawArtist || '').trim();
  if (!trimmed) return true;
  if (SUSPICIOUS_ARTIST_RE.test(trimmed)) return true;
  if (UPLOADER_CHANNEL_RE.test(rawArtist || '')) return true;
  return false;
}

function isNoiseBracketContent(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return true;
  if (SPEED_MULTIPLIER_TAG_RE.test(trimmed)) return true;
  if (/^(?:feat|ft|with)\.?\b/i.test(trimmed)) return true;
  if (/^from\s+["']/i.test(trimmed)) return true;
  return NOISE_WORDS_RE.test(trimmed);
}

/**
 * Strips decorative symbols, CJK/ASCII noise brackets, and leading/trailing
 * Nightcore/Sped-Up/Slowed/YouTube tags while preserving structural separators
 * (` - `, ` | `) and parenthetical artist hints.
 */
export function stripYouTubeAndVariantNoise(raw: string): string {
  let title = (raw || '')
    .normalize('NFKC')
    .replace(DECORATIVE_SYMBOLS_RE, ' ')
    .trim();

  let previous: string;
  do {
    previous = title;
    title = title
      .replace(CJK_BRACKETS_RE, (full, ...groups) => {
        const inner = groups.find((g) => typeof g === 'string') || '';
        return isNoiseBracketContent(inner) ? ' ' : ` ${inner.trim()} `;
      })
      .replace(/\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g, (tag) => {
        const inner = tag.slice(1, -1);
        return isNoiseBracketContent(inner) ? ' ' : tag;
      })
      .replace(EDGE_NOISE_PREFIX_RE, '')
      .replace(/\s+[-–—−|:]\s+([^–—−|:]+)$/, (suffix, tail: string) =>
        isNoiseBracketContent(tail) ? '' : suffix
      )
      .replace(EDGE_NOISE_SUFFIX_RE, '')
      .replace(/^[\s:|_+–—−-]+|[\s:|_+–—−-]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  } while (title !== previous);

  return title || (raw || '').trim();
}

function stripTrailingReworkYear(title: string): string | null {
  const stripped = title.replace(TRAILING_REWORK_YEAR_RE, '').trim();
  if (!stripped || stripped === title || stripped.length < 2) return null;
  if (/^(?:the|a|an|in|on|of|at|by|to)$/i.test(stripped)) return null;
  return stripped;
}

function extractTrailingBracketArtist(
  cleanedTitle: string,
): { title: string; artist: string } | null {
  const match = cleanedTitle.match(/^(.+?)\s*(?:\(([^()]+)\)|\[([^\[\]]+)\])\s*$/);
  if (!match) return null;

  const baseTitle = match[1].replace(/[\s:|_+–—−-]+$/g, '').trim();
  const rawInner = (match[2] ?? match[3] ?? '').trim();
  const inner = rawInner.replace(/^by\s+/i, '').trim();
  if (!baseTitle || baseTitle.length < 2 || !inner) return null;
  if (NON_ARTIST_PAREN_RE.test(inner) || isNoiseBracketContent(inner)) return null;

  const artist = cleanLyricsArtist(inner);
  if (!artist || isSuspiciousUploaderArtist(artist)) return null;

  return { title: baseTitle, artist };
}

function extractFeaturedArtistHint(rawTitle: string): string {
  const matches = rawTitle.match(/\(([^()]+)\)|\[([^\[\]]+)\]/g) || [];
  for (const tag of matches) {
    const inner = tag.slice(1, -1).trim();
    const featMatch = inner.match(FEAT_PAREN_RE);
    if (featMatch?.[1]) {
      const cleaned = cleanLyricsArtist(featMatch[1]);
      if (cleaned && !isSuspiciousUploaderArtist(cleaned)) return cleaned;
    }
  }
  return '';
}

function detectDirectionAndFlags(rawTitle: string, rawArtist: string): {
  isVariant: boolean;
  isMessyUpload: boolean;
  direction: TempoVariantDirection;
  hasSuspiciousArtist: boolean;
} {
  const tempo = detectTempoVariantMetadata(rawTitle, rawArtist);
  const combined = `${rawTitle || ''} ${rawArtist || ''}`;
  const extraSpedUp = /(?:anti[\s_-]*nightcore|nightcore|sped[\s_-]*up|speed[\s_-]*up|hands\s*up)/i.test(combined);
  const extraSlowed = /(?:daycore|slowed)/i.test(combined);
  const direction: TempoVariantDirection =
    tempo.direction !== 'none'
      ? tempo.direction
      : extraSpedUp
        ? 'sped_up'
        : extraSlowed
          ? 'slowed'
          : 'none';
  const isVariant = tempo.isVariant || direction !== 'none';
  const hasSuspiciousArtist = isSuspiciousUploaderArtist(rawArtist);
  const hasMessyTokens =
    DECORATIVE_SYMBOLS_RE.test(rawTitle) ||
    CJK_BRACKETS_RE.test(rawTitle) ||
    NOISE_WORDS_RE.test(rawTitle);

  // Reset stateful global regex lastIndex after .test()
  DECORATIVE_SYMBOLS_RE.lastIndex = 0;
  CJK_BRACKETS_RE.lastIndex = 0;

  return {
    isVariant,
    isMessyUpload: isVariant || hasSuspiciousArtist || hasMessyTokens,
    direction,
    hasSuspiciousArtist,
  };
}

/**
 * Builds a prioritized, deduplicated list of `{ title, artist }` candidates for
 * live lyrics lookup. Preserves normal non-variant tracks cleanly while rescuing
 * Nightcore / Sped-Up / Slowed / Remix / YouTube-uploader titles.
 */
export function buildLyricsQueryCandidates(
  rawTitle: string,
  rawArtist: string,
): NormalizedLyricsQueryPlan {
  const { isVariant, isMessyUpload, direction, hasSuspiciousArtist } =
    detectDirectionAndFlags(rawTitle, rawArtist);

  const baseQuery = lyricsSearchQueries(rawTitle, rawArtist);
  const cleanedArtist = hasSuspiciousArtist ? '' : baseQuery.artist;
  const normalizedArtistKey = normalizeLyricsText(cleanedArtist);
  const strippedTitle = stripYouTubeAndVariantNoise(rawTitle);
  const hadLeadingVariantPrefix = VARIANT_PREFIX_RE.test((rawTitle || '').normalize('NFKC'));

  const candidates: LyricsQueryCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (
    title: string,
    artist: string,
    reason: LyricsQueryCandidateReason,
    includeYearStripped = false,
  ) => {
    const cleanT = title.replace(/^[\s:|_+–—−-]+|[\s:|_+–—−-]+$/g, '').trim();
    const cleanA = artist.trim();
    if (!cleanT) return;
    const key = `${normalizeLyricsText(cleanT)}::${normalizeLyricsText(cleanA)}`;
    if (!normalizeLyricsText(cleanT) || seen.has(key)) return;
    seen.add(key);
    candidates.push({ title: cleanT, artist: cleanA, reason });

    if (includeYearStripped && isMessyUpload) {
      const withoutYear = stripTrailingReworkYear(cleanT);
      if (withoutYear) pushCandidate(withoutYear, cleanA, reason, false);
    }
  };

  // Non-variant, clean tracks use the exact standard query first.
  if (!isMessyUpload) {
    pushCandidate(baseQuery.title, cleanedArtist, 'primary');
    if (cleanedArtist) pushCandidate(baseQuery.title, '', 'title_only');
    return { isVariant, isMessyUpload, direction, hasSuspiciousArtist, candidates };
  }

  // Extract structured pairs from messy/Nightcore titles.
  const extractedPairs: Array<{ title: string; artist: string; swapped?: boolean }> = [];
  let baseTitleWithoutTrailingArtist = strippedTitle;

  // 1. Check trailing `(Artist)` or `[Artist]` after noise tags were stripped
  //    (e.g. "Hangover (Taio Cruz)" or "Fantasy Girl 2k23 [ReloaDee feat. Sarah Lahn]").
  const bracketArtist = extractTrailingBracketArtist(strippedTitle);
  if (bracketArtist) {
    baseTitleWithoutTrailingArtist = bracketArtist.title;
    extractedPairs.push({ title: bracketArtist.title, artist: bracketArtist.artist });
  }

  // 2. Check pipe-separated pairs ("On & On | Cartoon feat. Daniel Levi").
  const pipeParts = baseTitleWithoutTrailingArtist
    .split(PIPE_SPLIT_RE)
    .map((part) => stripYouTubeAndVariantNoise(part))
    .filter((part) => Boolean(part) && !isNoiseBracketContent(part));

  if (pipeParts.length >= 2) {
    const left = pipeParts[0];
    const right = pipeParts[pipeParts.length - 1];
    const leftArtist = cleanLyricsArtist(left);
    const rightArtist = cleanLyricsArtist(right);
    const leftMatchesRaw =
      Boolean(normalizedArtistKey) && normalizeLyricsText(leftArtist) === normalizedArtistKey;

    if (leftMatchesRaw) {
      extractedPairs.push({ title: right, artist: leftArtist });
      extractedPairs.push({ title: left, artist: rightArtist, swapped: true });
    } else {
      extractedPairs.push({ title: left, artist: rightArtist });
      if (cleanedArtist && normalizeLyricsText(right).includes(normalizedArtistKey)) {
        extractedPairs.push({ title: left, artist: cleanedArtist });
      }
      extractedPairs.push({ title: right, artist: leftArtist, swapped: true });
    }
    baseTitleWithoutTrailingArtist = leftMatchesRaw ? right : left;
  } else {
    // 3. Check dash-separated pairs ("Applause - Lady Gaga", "Flo Rida - Whistle", "21 – Millionaires").
    const dashParts = baseTitleWithoutTrailingArtist
      .split(DASH_SPLIT_RE)
      .map((part) => part.trim())
      .filter(Boolean);

    if (dashParts.length >= 2) {
      const left = dashParts[0];
      const right = dashParts.slice(1).join(' - ');
      const leftArtist = cleanLyricsArtist(left);
      const rightArtist = cleanLyricsArtist(right);
      const leftMatchesRaw =
        Boolean(normalizedArtistKey) && normalizeLyricsText(leftArtist) === normalizedArtistKey;
      const rightMatchesRaw =
        Boolean(normalizedArtistKey) && normalizeLyricsText(rightArtist) === normalizedArtistKey;

      const leftHasFeat = /\b(?:feat|ft)\.?\b/i.test(left);
      const rightHasFeat = /\b(?:feat|ft)\.?\b/i.test(right);

      // Nightcore uploads with a leading "Nightcore - ..." prefix frequently put
      // "Title - Artist", whereas unprefixed uploads ("Artist - Title (Nightcore)")
      // usually follow "Artist - Title".
      const preferTitleFirst =
        rightMatchesRaw || (!leftMatchesRaw && !leftHasFeat && (hadLeadingVariantPrefix || rightHasFeat));

      if (preferTitleFirst) {
        extractedPairs.push({ title: left, artist: rightArtist });
        extractedPairs.push({ title: right, artist: leftArtist, swapped: true });
        baseTitleWithoutTrailingArtist = left;
      } else {
        extractedPairs.push({ title: right, artist: leftArtist });
        extractedPairs.push({ title: left, artist: rightArtist, swapped: true });
        baseTitleWithoutTrailingArtist = right;
      }
    }
  }

  // Prioritize candidates:
  // - If we extracted an explicit artist from a Nightcore/messy title (and the raw
  //   artist is suspicious or does not match either side), try the extracted pair first.
  const primaryExtracted = extractedPairs.find((p) => !p.swapped);
  const extractedMatchesRaw =
    Boolean(normalizedArtistKey) &&
    Boolean(primaryExtracted) &&
    normalizeLyricsText(primaryExtracted!.artist) === normalizedArtistKey;

  if (primaryExtracted && (hasSuspiciousArtist || !extractedMatchesRaw)) {
    pushCandidate(primaryExtracted.title, primaryExtracted.artist, 'extracted', true);
    for (const pair of extractedPairs.slice(1)) {
      pushCandidate(
        pair.title,
        pair.artist,
        pair.swapped ? 'extracted_swapped' : 'cleaned',
        !pair.swapped,
      );
    }
    if (cleanedArtist) {
      pushCandidate(baseTitleWithoutTrailingArtist, cleanedArtist, 'cleaned', true);
      if (strippedTitle !== baseTitleWithoutTrailingArtist) {
        pushCandidate(strippedTitle, cleanedArtist, 'primary', false);
      }
    }
  } else {
    if (cleanedArtist) {
      pushCandidate(
        strippedTitle,
        cleanedArtist,
        strippedTitle === baseQuery.title ? 'primary' : 'cleaned',
        true,
      );
      if (baseQuery.title !== strippedTitle) {
        pushCandidate(baseQuery.title, cleanedArtist, 'primary', false);
      }
    }
    for (const pair of extractedPairs) {
      pushCandidate(
        pair.title,
        pair.artist,
        pair.swapped ? 'extracted_swapped' : 'extracted',
        !pair.swapped,
      );
    }
  }

  const featHint = extractFeaturedArtistHint(rawTitle);
  if (featHint) {
    pushCandidate(baseTitleWithoutTrailingArtist, featHint, 'cleaned', true);
  }

  // Always end with title-only fallbacks so uploader-only channels still resolve.
  pushCandidate(baseTitleWithoutTrailingArtist, '', 'title_only', true);
  if (strippedTitle !== baseTitleWithoutTrailingArtist) {
    pushCandidate(strippedTitle, '', 'title_only', false);
  }

  return { isVariant, isMessyUpload, direction, hasSuspiciousArtist, candidates };
}

/**
 * Checks whether a provider result's duration is plausible for the playing track,
 * accounting for Nightcore / Sped-Up (~1.2x-1.35x faster) and Slowed (~0.7x-0.9x)
 * scaling so normal-speed lyrics are never rejected for tempo differences.
 */
export function isDurationCompatibleForVariant(
  trackDurationSec: number,
  candidateDurationSec: number | undefined,
  direction: TempoVariantDirection,
): boolean {
  if (!candidateDurationSec || candidateDurationSec <= 0 || trackDurationSec <= 0) return true;
  const ratio = candidateDurationSec / trackDurationSec;
  if (direction === 'sped_up') return ratio >= 0.85 && ratio <= 1.65;
  if (direction === 'slowed') return ratio >= 0.55 && ratio <= 1.15;
  return Math.abs(candidateDurationSec - trackDurationSec) <= Math.max(15, trackDurationSec * 0.25);
}

/**
 * Scores how close a provider candidate's duration is to the expected original
 * track duration (lower is better).
 */
export function scoreLyricsDurationMatch(
  trackDurationSec: number,
  candidateDurationSec: number | undefined,
  direction: TempoVariantDirection,
): number {
  if (!candidateDurationSec || candidateDurationSec <= 0 || trackDurationSec <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const expectedOriginalSec =
    direction === 'sped_up'
      ? trackDurationSec * 1.25
      : direction === 'slowed'
        ? trackDurationSec * 0.8
        : trackDurationSec;
  return Math.abs(candidateDurationSec - expectedOriginalSec);
}

function normalizedCandidateTitleKeys(rawTitle: string): string[] {
  const keys = new Set<string>();
  const add = (value: string) => {
    const norm = normalizeLyricsText(value);
    if (norm) keys.add(norm);
  };
  add(cleanLyricsTitle(rawTitle));
  add(stripYouTubeAndVariantNoise(rawTitle));
  return [...keys];
}

/**
 * Selects the best LRCLIB search result for a candidate `(title, artist)` without
 * rejecting Nightcore / Sped-Up / Slowed candidates due to tempo-scaled duration
 * mismatch.
 */
export function pickBestLRCLibResult<T extends LRCLibCandidateLike>(
  results: readonly T[],
  wantedTitle: string,
  wantedArtist: string,
  trackDurationSec: number,
  direction: TempoVariantDirection,
): T | undefined {
  const wantedTitleNorm = normalizeLyricsText(wantedTitle);
  const wantedArtistNorm = normalizeLyricsText(wantedArtist);
  if (!wantedTitleNorm) return undefined;

  const matching = results.filter((item) => {
    if (!item || !(item.syncedLyrics || item.plainLyrics) || typeof item.trackName !== 'string') {
      return false;
    }
    const titleMatches = normalizedCandidateTitleKeys(item.trackName).includes(wantedTitleNorm);
    if (!titleMatches) return false;
    if (!wantedArtistNorm) return true;
    const itemArtistNorm = normalizeLyricsText(cleanLyricsArtist(item.artistName || ''));
    return itemArtistNorm === wantedArtistNorm;
  });

  if (matching.length === 0) return undefined;

  return matching.sort((a, b) => {
    const syncedDiff = Number(Boolean(b.syncedLyrics)) - Number(Boolean(a.syncedLyrics));
    if (syncedDiff !== 0) return syncedDiff;

    const aPlausible = isDurationCompatibleForVariant(trackDurationSec, a.duration, direction);
    const bPlausible = isDurationCompatibleForVariant(trackDurationSec, b.duration, direction);
    if (aPlausible !== bPlausible) return Number(bPlausible) - Number(aPlausible);

    return (
      scoreLyricsDurationMatch(trackDurationSec, a.duration, direction) -
      scoreLyricsDurationMatch(trackDurationSec, b.duration, direction)
    );
  })[0];
}
