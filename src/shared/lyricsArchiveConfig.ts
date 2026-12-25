export const LYRICS_ARCHIVE_SOURCE = 'Lyrics Archive';
export const DEFAULT_LYRICS_GITHUB_REPO = 'S1LOnik/archivetune-lyrics-db';

export function normalizeLyricsGithubRepo(value: string): string | undefined {
  const repo = value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '');
  const [owner, name, extra] = repo.split('/');
  if (extra !== undefined || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) ||
      !name || !/^[a-z0-9_.-]{1,100}$/i.test(name) || name === '.' || name === '..') return undefined;
  return repo;
}
