// What Lock In sees in the browser when the Swift helper and the extension don't cover it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FallbackSensor, tabRetryMs } from '../src/main/sensors/fallback';
import { Sampler } from '../src/main/sensors/sampler';
import type { Bridge } from '../src/main/sensors/bridge';
import type { HelperSensor } from '../src/main/sensors/helper';
import { DEFAULT_SETTINGS } from '../src/main/settings';

test('fallback: a browser that does not answer is asked again later, never given up on', async () => {
  let now = 1_000_000;
  let answer = '';
  let asked = 0;
  const f = new FallbackSensor({
    platform: 'darwin',
    now: () => now,
    run: async (cmd) => {
      if (cmd === 'osascript') asked++;
      return answer;
    },
  });
  // Chrome in front with no window open, or busy: no answer, again and again.
  for (let i = 0; i < 12; i++) {
    await f.pollTab('com.google.Chrome', 'Google Chrome');
    now += 1000;
  }
  assert.ok(asked >= 3 && asked < 12, `backs off (asked ${asked} times in 12 s)`);
  assert.equal(f.latestTab(), null);
  // Later (it used to stop for good after three misses, so no site in Chrome counted any more).
  answer = 'https://www.youtube.com/watch?v=x\nCats - YouTube\n';
  now += 6 * 60_000;
  await f.pollTab('com.google.Chrome', 'Google Chrome');
  assert.equal(f.latestTab()?.url, 'https://www.youtube.com/watch?v=x');
  // One answer resets the count: the next miss retries straight away.
  answer = '';
  await f.pollTab('com.google.Chrome', 'Google Chrome');
  const before = asked;
  await f.pollTab('com.google.Chrome', 'Google Chrome');
  assert.equal(asked, before + 1);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 20].map(tabRetryMs), [0, 0, 0, 15_000, 30_000, 60_000, 300_000]);
});

test("sampler: YouTube in Safari is YouTube, even with Chrome's extension connected on a work tab", async () => {
  const chromeTab = { tabId: 1, windowId: 1, url: 'https://docs.google.com/document/d/x', title: 'Deck notes', audible: false, playing: false, incognito: false, browser: 'Chrome' };
  const bridge = {
    connected: true,
    tabFor: (bundleId?: string) => (bundleId?.toLowerCase().startsWith('com.apple.safari') ? null : chromeTab),
  } as unknown as Bridge;
  let front = { app: 'Safari', bundleId: 'com.apple.Safari' };
  const helper = { latest: () => ({ ...front, t: Date.now(), receivedAt: Date.now() }) } as unknown as HelperSensor;
  const polled: string[] = [];
  const fallback = new FallbackSensor({
    platform: 'darwin',
    run: async (cmd, args) => {
      if (cmd !== 'osascript') return '';
      polled.push(args[1]);
      return 'https://www.youtube.com/watch?v=x\nCats - YouTube\n';
    },
  });
  const sampler = new Sampler({ helper, fallback, bridge, idleSec: () => 0, settings: () => DEFAULT_SETTINGS, selfRecording: () => false });

  sampler.pollFallbacks();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(polled.length, 1, 'asked Safari for its tab');
  assert.equal(sampler.sample()?.domain, 'youtube.com');

  // Back in Chrome: the extension's tab, and Chrome isn't asked.
  front = { app: 'Google Chrome', bundleId: 'com.google.Chrome' };
  sampler.pollFallbacks();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(polled.length, 1);
  assert.equal(sampler.sample()?.domain, 'docs.google.com');
});
