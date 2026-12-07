import { DESKTOP_RELEASES_URL, type UpdateRelease } from '../shared/desktopUpdater';

const versionPattern = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const numericIdentifier = /^\d+$/;

function parseVersion(value: string) {
  const match = versionPattern.exec(value);
  if (!match || match[0] !== value) throw new Error(`Invalid SemVer: ${value}`);
  const pre = match[4]?.split('.') ?? [];
  if (pre.some(id => numericIdentifier.test(id) && id.length > 1 && id.startsWith('0'))) {
    throw new Error(`Invalid SemVer: ${value}`);
  }
  return { core: match.slice(1, 4).map(BigInt), pre };
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (const [index, value] of a.core.entries()) {
    if (value !== b.core[index]) return value > b.core[index] ? 1 : -1;
  }
  if (!a.pre.length || !b.pre.length) return Number(!a.pre.length) - Number(!b.pre.length);
  for (const [index, id] of a.pre.entries()) {
    const other = b.pre[index];
    if (other === undefined) return 1;
    if (id === other) continue;
    const aNumeric = numericIdentifier.test(id);
    const bNumeric = numericIdentifier.test(other);
    if (aNumeric && bNumeric) return BigInt(id) > BigInt(other) ? 1 : -1;
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return id > other ? 1 : -1;
  }
  return a.pre.length === b.pre.length ? 0 : -1;
}

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
  digest?: string;
}

export interface DesktopRelease extends UpdateRelease {
  tag: string;
  assets: ReleaseAsset[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseDesktopRelease(data: unknown): DesktopRelease {
  if (!isRecord(data) || typeof data.tag_name !== 'string' || data.draft !== false || data.prerelease !== false) {
    throw new Error('GitHub did not return a published stable desktop release.');
  }
  const tag = data.tag_name;
  if (parseVersion(tag).pre.length) throw new Error('The desktop release tag is a prerelease.');
  const url = `${DESKTOP_RELEASES_URL}/tag/${encodeURIComponent(tag)}`;
  const assets: ReleaseAsset[] = [];
  for (const asset of Array.isArray(data.assets) ? data.assets : []) {
    if (!isRecord(asset) || typeof asset.name !== 'string' || !/^[\w.-]+$/.test(asset.name) ||
        typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
        asset.state !== 'uploaded') continue;
    const downloadUrl = `${DESKTOP_RELEASES_URL}/download/${encodeURIComponent(tag)}/${asset.name}`;
    if (asset.browser_download_url !== downloadUrl) continue;
    assets.push({
      name: asset.name,
      url: downloadUrl,
      size: asset.size,
      digest: typeof asset.digest === 'string' ? asset.digest : undefined,
    });
  }
  const version = tag.replace(/^v/, '');
  return {
    version,
    tag,
    url,
    title: typeof data.name === 'string' && data.name.trim() ? data.name : `v${version}`,
    notes: typeof data.body === 'string' ? data.body : '',
    assets,
  };
}

export function selectLinuxAsset(release: DesktopRelease, arch: string, format: 'AppImage' | 'tar.gz') {
  return release.assets.find(asset => asset.name === `ArchiveTune-${release.version}-linux-${arch}.${format}`);
}
