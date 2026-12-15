// Deezer search returns catalog metadata. Only playback verifies the requested format.
export function rankSourceCandidates<T extends { id: string; source: string; lossless?: boolean }>(
  candidates: T[],
  activeDeezer?: { id: string; lossless: boolean },
) {
  const unverified = (candidate: T) => candidate.source === 'deezer' &&
    (candidate.id !== activeDeezer?.id || Boolean(candidate.lossless) !== activeDeezer.lossless);
  const ranked = [...candidates].sort((a, b) => Number(unverified(a)) - Number(unverified(b)));
  return { ranked, recommended: ranked.find(candidate => !unverified(candidate)), unverified };
}
