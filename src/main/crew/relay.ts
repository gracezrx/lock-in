// The wire between friends: one ntfy topic per crew (ntfy.sh by default, or your own server).
// We subscribe over a WebSocket and publish with a plain POST. Messages are already encrypted.
import { WebSocket } from 'ws';

export interface RelayMessage {
  id: string;
  time: number;
  text: string;
}

/** The day's message allowance on the relay, for this internet connection. */
export interface RelayQuota {
  limit: number;
  remaining: number;
  /** When it starts over (ms). */
  resetAt: number;
}

export interface Relay {
  start(topic: string, sinceSec: number): void;
  stop(): void;
  publish(topic: string, text: string): Promise<boolean>;
  /** What's left of today's allowance; null when the server has no limit or doesn't say. */
  quota?(): Promise<RelayQuota | null>;
  connected: boolean;
}

/** No word from the relay for this long (it sends a keepalive every 45 s): the connection is dead. */
export const SILENT_MS = 100_000;
const PING_MS = 30_000;

export interface NtfyRelayDeps {
  server: () => string;
  onMessage: (m: RelayMessage) => void;
  onState: (connected: boolean, error?: string) => void;
  log: (m: string) => void;
  http?: typeof fetch;
  socket?: (url: string) => WebSocket;
  /** Tests: how quiet is dead, and how often to ping. */
  silentMs?: number;
  pingMs?: number;
}

export function relayUrls(server: string, topic: string, since: string): { ws: string; post: string } {
  const base = server.trim().replace(/\/+$/, '') || 'https://ntfy.sh';
  return {
    post: `${base}/${encodeURIComponent(topic)}`,
    ws: `${base.replace(/^http/i, 'ws')}/${encodeURIComponent(topic)}/ws?since=${encodeURIComponent(since)}`,
  };
}

export class NtfyRelay implements Relay {
  private ws: WebSocket | null = null;
  private topic = '';
  private lastId = '';
  private retry = 0;
  private timer: NodeJS.Timeout | null = null;
  private alive = false;
  private watch: NodeJS.Timeout | null = null;
  connected = false;

  constructor(private d: NtfyRelayDeps) {}

  start(topic: string, sinceSec: number): void {
    this.stop();
    this.topic = topic;
    this.alive = true;
    this.lastId = '';
    const sec = Math.max(1, Math.round(sinceSec));
    this.open(sec % 3600 === 0 ? `${sec / 3600}h` : `${sec}s`);
  }

  private open(since: string): void {
    if (!this.alive) return;
    const { ws: url } = relayUrls(this.d.server(), this.topic, since);
    let ws: WebSocket;
    try {
      ws = this.d.socket ? this.d.socket(url) : new WebSocket(url, { handshakeTimeout: 15_000 });
    } catch (e) {
      this.fail((e as Error).message);
      return;
    }
    this.ws = ws;
    // A connection can die without closing (the Mac slept, the Wi-Fi changed): then nothing from
    // friends arrives, they look offline and their bombs never land. Ping it, and start over when
    // it goes quiet.
    let heard = Date.now();
    if (this.watch) clearInterval(this.watch);
    this.watch = setInterval(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - heard > (this.d.silentMs ?? SILENT_MS)) {
        this.d.log('[crew] relay went quiet; reconnecting');
        ws.terminate();
        return;
      }
      try {
        ws.ping();
      } catch {
        /* closing */
      }
    }, this.d.pingMs ?? PING_MS);
    this.watch.unref?.();
    ws.on('pong', () => (heard = Date.now()));
    ws.on('open', () => {
      heard = Date.now();
      this.retry = 0;
      this.setConnected(true);
    });
    ws.on('message', (raw) => {
      heard = Date.now();
      let m: { id?: string; time?: number; event?: string; message?: string };
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (m.event !== 'message' || typeof m.message !== 'string') return;
      if (m.id) this.lastId = m.id;
      this.d.onMessage({ id: m.id ?? '', time: (m.time ?? Date.now() / 1000) * 1000, text: m.message });
    });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.watch) clearInterval(this.watch);
      this.watch = null;
      this.fail('');
    });
    ws.on('error', (e) => this.d.log(`[crew] relay: ${e.message}`));
  }

  private fail(reason: string): void {
    this.setConnected(false, reason || undefined);
    if (!this.alive) return;
    // Back off: 2 s, 4 s, 8 s… up to a minute. Pick up where we left off.
    const wait = Math.min(60_000, 2000 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.open(this.lastId || '10m'), wait);
  }

  private setConnected(on: boolean, error?: string): void {
    if (this.connected === on && !error) return;
    this.connected = on;
    this.d.onState(on, error);
  }

  stop(): void {
    this.alive = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      /* already closed */
    }
    this.connected = false;
  }

  /** ntfy's own account page says how many messages this connection has left today. */
  async quota(): Promise<RelayQuota | null> {
    const base = this.d.server().trim().replace(/\/+$/, '') || 'https://ntfy.sh';
    try {
      const res = await (this.d.http ?? fetch)(`${base}/v1/account`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return null;
      const a = (await res.json()) as { limits?: { messages?: number }; stats?: { messages_remaining?: number; reset_at?: number } };
      const limit = Number(a.limits?.messages);
      const remaining = Number(a.stats?.messages_remaining);
      const resetAt = Number(a.stats?.reset_at) * 1000;
      if (!(limit > 0) || !Number.isFinite(remaining) || !(resetAt > 0)) return null;
      return { limit, remaining, resetAt };
    } catch {
      return null;
    }
  }

  async publish(topic: string, text: string): Promise<boolean> {
    const { post } = relayUrls(this.d.server(), topic, '0');
    try {
      const res = await (this.d.http ?? fetch)(post, { method: 'POST', body: text, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) this.d.log(`[crew] relay said ${res.status} ${(await res.text()).slice(0, 120)}`);
      return res.ok;
    } catch (e) {
      this.d.log(`[crew] could not send: ${(e as Error).message}`);
      return false;
    }
  }
}
