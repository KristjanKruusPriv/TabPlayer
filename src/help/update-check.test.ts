// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const day = 24 * 60 * 60 * 1000;
const latest = () => import('./update-check');

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('checks the new public GitHub repository even when the previous upstream was checked today', async () => {
  localStorage.setItem('tabplayer.updateCheck', JSON.stringify({ checkedAt: Date.now(), tag: 'v99.0.0', failed: false }));
  const request = vi.fn(async () => Response.json({ tag_name: 'v1.10.0' }));
  vi.stubGlobal('fetch', request);
  const { checkForUpdate } = await latest();

  expect(await checkForUpdate()).toEqual({ status: 'available', version: '1.10.0' });
  expect(request).toHaveBeenCalledWith(
    'https://api.github.com/repos/KristjanKruusPriv/TabPlayer/releases/latest',
    expect.objectContaining({ credentials: 'omit' }),
  );
});

it('shares a pending check and reuses the saved result after restarting the app', async () => {
  const request = vi.fn(async () => Response.json({ tag_name: 'v1.0.0' }));
  vi.stubGlobal('fetch', request);
  const { checkForUpdate } = await latest();

  expect(await Promise.all([checkForUpdate(), checkForUpdate()])).toEqual([
    { status: 'current' }, { status: 'current' },
  ]);
  vi.resetModules();
  vi.setSystemTime(Date.now() + day - 1);
  const restarted = await latest();
  expect(await restarted.checkForUpdate()).toEqual({ status: 'current' });
  expect(request).toHaveBeenCalledTimes(1);

  vi.setSystemTime(Date.now() + 1);
  request.mockImplementationOnce(async () => Response.json({ tag_name: 'v2.0.0' }));
  expect(await restarted.checkForUpdate()).toEqual({ status: 'available', version: '2.0.0' });
  expect(request).toHaveBeenCalledTimes(2);
});

it('checks again when the cached result expires while the app stays open', async () => {
  const request = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', request);
  const { checkForUpdate, startUpdateChecks } = await latest();
  expect(await checkForUpdate()).toEqual({ status: 'current' });

  vi.setSystemTime(Date.now() + day - 60_000);
  startUpdateChecks();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledTimes(2);
});

it('reports a failed check and waits until the next day to retry', async () => {
  const request = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', request);
  const { checkForUpdate } = await latest();
  expect(await checkForUpdate()).toEqual({ status: 'unavailable' });
  expect(await checkForUpdate()).toEqual({ status: 'unavailable' });
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(['release-latest', 'v2.0.0-rc.1'])('does not advertise a non-stable tag %s', async tag_name => {
  vi.stubGlobal('fetch', async () => Response.json({ tag_name }));
  const { checkForUpdate } = await latest();
  expect(await checkForUpdate()).toEqual({ status: 'unavailable' });
});
