// Reduced sensing for when the Swift helper is not built:
//  - front app via `lsappinfo` (no permission needed)
//  - browser tab URL and title via AppleScript (asks for Automation permission once per browser)
import { execFile } from 'node:child_process';

export interface FrontApp {
  app: string;
  bundleId?: string;
  at: number;
}

export interface BrowserTab {
  url?: string;
  title?: string;
  at: number;
}

export type Run = (cmd: string, args: string[], timeoutMs?: number) => Promise<string>;

const run: Run = (cmd, args, timeoutMs = 1500) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });

/**
 * How long to wait before asking a browser again after `n` misses in a row. A miss is normal now
 * and then (the browser is busy, or in front with no window open), so the first two retry at once;
 * after that the waits grow to five minutes, and it never stops trying.
 */
export function tabRetryMs(n: number): number {
  return n < 3 ? 0 : Math.min(5 * 60_000, 15_000 * 2 ** (n - 3));
}

export interface FallbackOptions {
  run?: Run;
  now?: () => number;
  platform?: string;
}

const CHROME_FAMILY: Record<string, string> = {
  'com.google.chrome': 'com.google.Chrome',
  'com.google.chrome.canary': 'com.google.Chrome.canary',
  'company.thebrowser.browser': 'company.thebrowser.Browser',
  'com.brave.browser': 'com.brave.Browser',
  'com.microsoft.edgemac': 'com.microsoft.edgemac',
  'com.vivaldi.vivaldi': 'com.vivaldi.Vivaldi',
  'com.operasoftware.opera': 'com.operasoftware.Opera',
  'org.chromium.chromium': 'org.chromium.Chromium',
};

export class FallbackSensor {
  private front: FrontApp | null = null;
  private tab: BrowserTab | null = null;
  private busy = false;
  private tabBusy = false;
  /** Misses in a row per browser, and when to ask it again. */
  private tabFailures = new Map<string, { n: number; until: number }>();
  private run: Run;
  private now: () => number;
  private mac: boolean;

  constructor(o: FallbackOptions = {}) {
    this.run = o.run ?? run;
    this.now = o.now ?? Date.now;
    this.mac = (o.platform ?? process.platform) === 'darwin';
  }

  async pollFront(): Promise<void> {
    if (!this.mac || this.busy) return;
    this.busy = true;
    try {
      const asn = (await this.run('lsappinfo', ['front'])).trim();
      if (!asn) return;
      const info = await this.run('lsappinfo', ['info', asn]);
      // Handles both the default format ("Finder" ASN:… / bundleID="…") and the key=value format.
      const name = /^"([^"]+)"\s+ASN:/m.exec(info)?.[1] ?? /"LSDisplayName"="([^"]*)"/.exec(info)?.[1];
      const bundleId = /bundleID="([^"]*)"/.exec(info)?.[1] ?? /"CFBundleIdentifier"="([^"]*)"/.exec(info)?.[1];
      if (name) this.front = { app: name, bundleId, at: this.now() };
    } finally {
      this.busy = false;
    }
  }

  latestFront(maxAgeMs = 5000): FrontApp | null {
    if (!this.front || this.now() - this.front.at > maxAgeMs) return null;
    return this.front;
  }

  /** Ask the browser for its active tab. Only used when that browser has no extension connected. */
  async pollTab(bundleId: string | undefined, appName: string): Promise<void> {
    if (!this.mac || this.tabBusy || !bundleId) return;
    const key = bundleId.toLowerCase();
    // Lock In runs for days: a browser that didn't answer a few times is asked again later, not
    // never (that left every site in it unseen, so nothing counted as a distraction).
    const missed = this.tabFailures.get(key);
    if (missed && this.now() < missed.until) return;
    let script: string | null = null;
    const chromeId = CHROME_FAMILY[key];
    if (chromeId) {
      script = `tell application id "${chromeId}" to return (URL of active tab of front window) & linefeed & (title of active tab of front window)`;
    } else if (key === 'com.apple.safari') {
      script = `tell application id "com.apple.Safari" to return (URL of front document) & linefeed & (name of front document)`;
    }
    if (!script) return;
    this.tabBusy = true;
    try {
      const out = await this.run('osascript', ['-e', script], 1200);
      if (!out.trim()) {
        const n = (missed?.n ?? 0) + 1;
        this.tabFailures.set(key, { n, until: this.now() + tabRetryMs(n) });
        return;
      }
      this.tabFailures.delete(key);
      const [url, ...rest] = out.replace(/\n$/, '').split('\n');
      this.tab = { url: url?.trim(), title: rest.join(' ').trim() || undefined, at: this.now() };
      void appName;
    } finally {
      this.tabBusy = false;
    }
  }

  latestTab(maxAgeMs = 4000): BrowserTab | null {
    if (!this.tab || this.now() - this.tab.at > maxAgeMs) return null;
    return this.tab;
  }
}
