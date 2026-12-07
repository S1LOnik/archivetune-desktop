export const DESKTOP_REPOSITORY = 'S1LOnik/archivetune-desktop';
export const DESKTOP_REPOSITORY_URL = `https://github.com/${DESKTOP_REPOSITORY}`;
export const DESKTOP_RELEASES_URL = `${DESKTOP_REPOSITORY_URL}/releases`;
export const DESKTOP_ISSUES_URL = `${DESKTOP_REPOSITORY_URL}/issues`;
export const DESKTOP_LATEST_RELEASE_API = `https://api.github.com/repos/${DESKTOP_REPOSITORY}/releases/latest`;

export interface UpdateRelease {
  version: string;
  title: string;
  notes: string;
  url: string;
}

export interface UpdateState {
  currentVersion: string;
  release: UpdateRelease | null;
  available: boolean;
  canInstall: boolean;
  phase: 'idle' | 'checking' | 'checked' | 'installing' | 'ready' | 'error';
  message?: string;
  progress?: number;
}
