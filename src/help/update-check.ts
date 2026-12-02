import { browserStorage } from '../i18n/storage';
import { appVersion } from './help-topics';

const releaseRepository = 'KristjanKruusPriv/TabPlayer';
const latestRelease = `https://api.github.com/repos/${releaseRepository}/releases/latest`;
export const releasesPage = `https://github.com/${releaseRepository}/releases/latest`;
const cacheKey = `tabplayer.updateCheck:${releaseRepository}`;
const dayMs = 24 * 60 * 60 * 1000;

type Check = { checkedAt: number; tag: string | null; failed: boolean };
export type UpdateResult =
  | { status: 'current' | 'unavailable' }
  | { status: 'available'; version: string };

let cached: Check | undefined;
let pending: Promise<UpdateResult> | undefined;

function stableVersion(tag: unknown): number[] | undefined {
  if (typeof tag !== 'string') return;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[\w.-]+)?$/.exec(tag);
  const parts = match?.slice(1).map(Number);
  return parts?.every(Number.isSafeInteger) ? parts : undefined;
}

function readCheck(): Check | undefined {
  if (cached) return cached;
  try {
    const raw = browserStorage()?.getItem(cacheKey);
    if (!raw) return;
    const value = JSON.parse(raw) as Check | null;
    if (value && Number.isSafeInteger(value.checkedAt) && typeof value.failed === 'boolean' &&
        (value.tag === null || stableVersion(value.tag))) cached = value;
  } catch {
    // The check still works if browser storage is unavailable.
  }
  return cached;
}

function result(check: Check): UpdateResult {
  if (check.failed) return { status: 'unavailable' };
  const latest = stableVersion(check.tag);
  const installed = stableVersion(appVersion);
  if (!latest || !installed) return { status: 'current' };
  const different = latest.findIndex((component, index) => component !== installed[index]);
  return different >= 0 && latest[different] > installed[different]
    ? { status: 'available', version: latest.join('.') }
    : { status: 'current' };
}

async function requestCheck(checkedAt: number): Promise<UpdateResult> {
  const check: Check = { checkedAt, tag: null, failed: false };
  try {
    const response = await fetch(latestRelease, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 404) {
      if (!response.ok) throw new Error('GitHub release check failed');
      const release = await response.json() as { tag_name?: unknown };
      if (typeof release.tag_name !== 'string' || !stableVersion(release.tag_name)) {
        throw new Error('GitHub release has an unsupported version tag');
      }
      check.tag = release.tag_name;
    }
  } catch {
    check.failed = true;
  }
  cached = check;
  try {
    browserStorage()?.setItem(cacheKey, JSON.stringify(check));
  } catch {
    // Keep using the in-memory result for this session.
  }
  return result(check);
}

export function checkForUpdate(): Promise<UpdateResult> {
  if (pending) return pending;
  const now = Date.now(), previous = readCheck();
  if (previous && now >= previous.checkedAt && now - previous.checkedAt < dayMs) {
    return Promise.resolve(result(previous));
  }
  pending = requestCheck(now).finally(() => { pending = undefined; });
  return pending;
}

export function startUpdateChecks(): void {
  const refresh = async () => {
    await checkForUpdate();
    const checkedAt = readCheck()!.checkedAt;
    const elapsed = Math.max(0, Date.now() - checkedAt);
    setTimeout(() => { void refresh(); }, Math.max(0, dayMs - elapsed));
  };
  void refresh();
}
