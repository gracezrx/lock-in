import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeSecret, crewKeys, formatCode, newCode, normalizeCode, open, seal } from '../src/main/crew/code';
import { BOMB_FRESH_MS, BOMBS_PER_DAY, Crew, HEARTBEAT_MS, LOCKED_HEARTBEAT_MS, ONLINE_MS, SETTLE_MS, clean, packTodos, parseMsg, type BombOutcome, type CrewData, type LocalStatus } from '../src/main/crew/crew';
import { relayUrls, type Relay, type RelayMessage } from '../src/main/crew/relay';
import { DEFAULT_CREW } from '../src/shared/templates';
import type { CrewSettings, CrewStats } from '../src/shared/types';

test('invite codes: 26 characters, forgiving to type, and the only secret', () => {
  const code = newCode();
  assert.match(code, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){4}-[0-9A-Z]$/);
  assert.equal(normalizeCode(code).length, 26);
  assert.ok(codeSecret(code));
  assert.ok(codeSecret(code.toLowerCase().replace(/-/g, ' ')), 'lower case with spaces');
  assert.equal(codeSecret(normalizeCode(code).replace(/0/g, 'O')) !== null, true, 'O for zero');
  assert.equal(codeSecret('hello'), null);
  assert.equal(formatCode('abcde fghjk'), 'ABCDE-FGHJK');
  const a = crewKeys(code)!;
  const b = crewKeys(code.toLowerCase())!;
  assert.equal(a.topic, b.topic);
  assert.match(a.topic, /^lockin-[0-9a-f]{32}$/);
  assert.notEqual(crewKeys(newCode())!.topic, a.topic);
});

test('messages are sealed: only the crew can read them, and tampering is caught', () => {
  const k = crewKeys(newCode())!;
  const other = crewKeys(newCode())!;
  const sealed = seal(k.key, { hi: 'there' });
  assert.ok(!sealed.includes('there'));
  assert.deepEqual(open(k.key, sealed), { hi: 'there' });
  assert.equal(open(other.key, sealed), null);
  // One character in the middle of the ciphertext, changed for sure (it used to sometimes "change" an A to an A).
  const i = Math.floor(sealed.length / 2);
  const flipped = sealed.slice(0, i) + (sealed[i] === 'A' ? 'B' : 'A') + sealed.slice(i + 1);
  assert.equal(open(k.key, flipped), null);
  assert.equal(open(k.key, 'not ours'), null);
});

test('incoming messages are checked field by field', () => {
  assert.equal(parseMsg({ v: 2, t: 'status' }), null);
  assert.equal(parseMsg({ v: 1, t: 'status', from: 'x', at: 1, state: 'hacking' }), null);
  const b = parseMsg({ v: 1, t: 'bomb', from: 'x', name: 'Sam\u0000‮', at: 1, id: 'i', to: 'y', insult: 'x'.repeat(500) });
  assert.ok(b && b.t === 'bomb');
  assert.equal(b && 'insult' in b ? b.insult.length : 0, 140);
  assert.equal(b?.name, 'Sam');
  assert.equal(clean('  a\n\tb  ', 10), 'a b');
  const s = parseMsg({ v: 1, t: 'status', from: 'x', at: 1, state: 'free', stats: { todayMin: 1e9, weekMin: -5, streak: 'lots' } });
  assert.ok(s && s.t === 'status');
  assert.deepEqual(s && 'stats' in s ? s.stats : null, { todayMin: 1440, weekMin: 0, streak: 0, roastedWeek: 0, bombsThrownWeek: 0, achievements: 0 });
});

test('relay addresses for ntfy.sh and your own server', () => {
  assert.deepEqual(relayUrls('https://ntfy.sh/', 'lockin-abc', '12h'), { post: 'https://ntfy.sh/lockin-abc', ws: 'wss://ntfy.sh/lockin-abc/ws?since=12h' });
  assert.equal(relayUrls('http://192.168.1.5:8080', 't', 'x').ws, 'ws://192.168.1.5:8080/t/ws?since=x');
});

// ---- a crew of friends on an in-memory relay ---------------------------------------------

class Hub {
  subs = new Map<string, Set<(m: RelayMessage) => void>>();
  seq = 0;
  delay = 0;
  published = 0;
  constructor(public clock: { now: number }) {}
  relay(): Relay & { bind: (fn: (m: RelayMessage) => void, state: (on: boolean) => void) => void } {
    let topic = '';
    let deliver: (m: RelayMessage) => void = () => undefined;
    let onState: (on: boolean) => void = () => undefined;
    const hub = this;
    return {
      connected: false,
      bind(fn, state) {
        deliver = fn;
        onState = state;
      },
      start(t) {
        topic = t;
        if (!hub.subs.has(t)) hub.subs.set(t, new Set());
        hub.subs.get(t)!.add((m) => deliver(m));
        this.connected = true;
        onState(true);
      },
      stop() {
        this.connected = false;
      },
      async publish(t, text) {
        hub.published++;
        const m = { id: `m${++hub.seq}`, time: hub.clock.now, text };
        for (const fn of hub.subs.get(t) ?? []) {
          if (hub.delay) {
            // The message sits in transit while time passes.
            hub.clock.now += hub.delay;
          }
          fn(m);
        }
        void topic;
        return true;
      },
    };
  }
}

const STATS: CrewStats = { todayMin: 30, weekMin: 200, streak: 2, roastedWeek: 1, bombsThrownWeek: 0, achievements: 3 };

function friend(hub: Hub, name: string) {
  const settings: CrewSettings = { ...DEFAULT_CREW, name };
  let data: CrewData | null = null;
  const local: LocalStatus = { state: 'free', since: hub.clock.now, stats: { ...STATS } };
  const bombs: { name: string; insult: string }[] = [];
  let answer: BombOutcome = 'hit';
  const relay = hub.relay();
  const crew = new Crew({
    settings: () => settings,
    saveSettings: (p) => Object.assign(settings, p),
    relay,
    load: () => data,
    save: (d) => (data = structuredClone(d)),
    local: () => local,
    onBomb: (b) => {
      bombs.push({ name: b.name, insult: b.insult });
      return answer;
    },
    onChange: () => undefined,
    log: () => undefined,
    now: () => hub.clock.now,
  });
  relay.bind((m) => crew.receive(m), (on) => crew.setConnection(on));
  return {
    crew,
    settings,
    local,
    bombs,
    set answer(a: BombOutcome) {
      answer = a;
    },
    member: (id: string) => crew.view().members.find((m) => m.id === id)!,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

function crewOf(...names: string[]) {
  const clock = { now: new Date('2026-10-26T10:00:00').getTime() };
  const hub = new Hub(clock);
  const people = names.map((n) => friend(hub, n));
  const code = people[0].crew.create('Library gremlins', names[0]);
  for (const p of people.slice(1)) assert.deepEqual(p.crew.join(code.toLowerCase(), p.settings.name), { ok: true });
  return { clock, hub, people, code };
}

async function everyoneTicks(people: ReturnType<typeof friend>[]) {
  for (const p of people) p.crew.tick();
  await flush();
}

test('friends see each other, and the crew name travels with the invite', async () => {
  const { people } = crewOf('Grace', 'Sam', 'Lee');
  const [grace, sam, lee] = people;
  sam.local.state = 'locked';
  sam.local.goal = 'Problem set 4';
  sam.local.sessionMin = 12;
  lee.local.state = 'drifting';
  await everyoneTicks(people);
  const v = grace.crew.view();
  assert.equal(v.joined, true);
  assert.equal(v.members[0].me, true);
  assert.deepEqual(v.members.slice(1).map((m) => [m.name, m.state, m.bombable]), [
    ['Sam', 'locked', false],
    ['Lee', 'drifting', true],
  ]);
  assert.equal(v.members[1].goal, 'Problem set 4');
  assert.equal(sam.settings.crewName, 'Library gremlins');
  assert.ok(grace.crew.view().feed.some((f) => f.text === 'Sam locked in on Problem set 4.'));
});

test('a bomb lands on a friend who is not locked in, with your insult, and uses one of your 3', async () => {
  const { people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  assert.equal(grace.crew.bombsLeft(), BOMBS_PER_DAY);
  const r = await grace.crew.throwBomb(sam.crew.me, 'Your deck called. It misses you.');
  await flush();
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(sam.bombs, [{ name: 'Grace', insult: 'Your deck called. It misses you.' }]);
  assert.equal(grace.crew.bombsLeft(), 2);
  assert.ok(sam.crew.view().feed.some((f) => f.text === 'Grace bombed you: “Your deck called. It misses you.”'));
  assert.deepEqual(grace.crew.events().map((e) => [e.type, e.outcome]), [['thrown', 'hit']]);
  assert.deepEqual(sam.crew.events().map((e) => [e.type, e.outcome]), [['received', 'hit']]);
});

test('no bombs on friends who are locked in, away, or offline; none past 3 a day', async () => {
  const { clock, people } = crewOf('Grace', 'Sam', 'Lee');
  const [grace, sam, lee] = people;
  sam.local.state = 'locked';
  lee.local.state = 'away';
  await everyoneTicks(people);
  assert.match((await grace.crew.throwBomb(sam.crew.me, 'hi')).error ?? '', /locked in/);
  assert.match((await grace.crew.throwBomb(lee.crew.me, 'hi')).error ?? '', /isn't at their computer/);
  lee.local.state = 'free';
  await everyoneTicks(people);
  clock.now += SETTLE_MS + 1000;
  await everyoneTicks(people);
  for (let i = 0; i < 3; i++) assert.equal((await grace.crew.throwBomb(lee.crew.me, `bomb ${i}`)).ok, true);
  assert.match((await grace.crew.throwBomb(lee.crew.me, 'one more')).error ?? '', /No bombs left today/);
  // A friend who goes quiet for 45 minutes is offline.
  clock.now += ONLINE_MS + 1000;
  const lv = grace.member(lee.crew.me);
  assert.equal(lv.state, 'offline');
  assert.equal(lv.bombable, false);
});

test('a bomb that arrives after they locked in bounces, and the thrower gets it back', async () => {
  const { people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  sam.answer = 'bounced';
  assert.equal((await grace.crew.throwBomb(sam.crew.me, 'gotcha')).ok, true);
  await flush();
  assert.equal(grace.crew.bombsLeft(), 3);
  assert.ok(grace.crew.view().feed.some((f) => f.text.startsWith('Your bomb bounced off Sam')));
});

test('the person bombed enforces the limit, so a tampered app cannot spam them', async () => {
  const { clock, people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  for (let i = 0; i < 3; i++) await grace.crew.throwBomb(sam.crew.me, `bomb ${i}`);
  await flush();
  assert.equal(sam.bombs.length, 3);
  // Grace's app "thinks" it's tomorrow; Sam's day hasn't changed.
  const realNow = clock.now;
  clock.now = realNow + 86_400_000;
  assert.equal(grace.crew.bombsLeft(), 3);
  clock.now = realNow;
  (grace.crew as unknown as { data: CrewData }).data.thrown = { day: '2026-10-26', ids: [], refunded: [] };
  assert.equal((await grace.crew.throwBomb(sam.crew.me, 'fourth')).ok, true);
  await flush();
  assert.equal(sam.bombs.length, 3, 'Sam ignores the fourth');
});

test("bombs sent while you were offline don't go off when you come back", async () => {
  const { hub, people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  hub.delay = BOMB_FRESH_MS + 1000;
  await grace.crew.throwBomb(sam.crew.me, 'late');
  hub.delay = 0;
  await flush();
  assert.equal(sam.bombs.length, 0);
  assert.ok(sam.crew.view().feed.some((f) => f.text.includes('while you were away')));
});

test('drifting settles for a minute before friends hear about it; locking in is instant', async () => {
  const { clock, hub, people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  const before = hub.published;
  sam.local.state = 'drifting';
  sam.crew.tick();
  clock.now += 5000;
  sam.crew.tick();
  await flush();
  assert.equal(hub.published, before, 'not yet');
  assert.equal(grace.member(sam.crew.me).state, 'free');
  clock.now += SETTLE_MS - 4000;
  sam.crew.tick();
  await flush();
  assert.equal(grace.member(sam.crew.me).state, 'drifting');
  sam.local.state = 'locked';
  sam.crew.tick();
  await flush();
  assert.equal(grace.member(sam.crew.me).state, 'locked');
});

test('leaving tells the crew and forgets the code', async () => {
  const { people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  await sam.crew.leave();
  await flush();
  assert.equal(sam.crew.joined, false);
  assert.equal(sam.settings.code, '');
  assert.equal(grace.crew.view().members.length, 1);
  assert.ok(grace.crew.view().feed.some((f) => f.text === 'Sam left the crew.'));
  assert.deepEqual(grace.crew.join('nope', 'x').ok, false);
});

test('shared to-dos: a few short titles that always fit in one relay message', () => {
  const t = packTodos(['a'.repeat(200), 'Problem set 4', ...Array.from({ length: 20 }, (_, i) => `Task ${i}`)], ['Sent the deck']);
  assert.equal(t.open.length, 8);
  assert.equal(t.open[0].length, 60);
  assert.equal(t.openCount, 22);
  assert.deepEqual(t.done, ['Sent the deck']);
  const wide = packTodos(Array.from({ length: 8 }, () => '写'.repeat(80)), Array.from({ length: 12 }, () => '完'.repeat(80)));
  assert.ok(Buffer.byteLength(JSON.stringify(wide)) <= 1800);
  assert.equal(wide.openCount, 8);
  assert.equal(wide.doneCount, 12);
  const s = parseMsg({ v: 1, t: 'status', from: 'x', at: 1, state: 'free', todos: { open: ['ok', 7, 'x'.repeat(300)], done: 'nope', openCount: -3 } });
  assert.deepEqual(s && 'todos' in s ? s.todos : null, { open: ['ok', 'x'.repeat(60)], done: [], openCount: 2, doneCount: 0 });
});

test('friends who share their to-dos: the crew sees the list, and the feed says when something gets done', async () => {
  const { clock, people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  sam.settings.shareTodos = true;
  sam.local.todos = packTodos(['Problem set 4', 'Email the TA'], ['Read chapter 3']);
  await everyoneTicks(people);
  const seen = grace.crew.view().members.find((m) => m.name === 'Sam')!;
  assert.deepEqual(seen.todos, { open: ['Problem set 4', 'Email the TA'], done: ['Read chapter 3'], openCount: 2, doneCount: 1 });
  // The first status only sets the baseline: no feed line for what was done before.
  assert.ok(!grace.crew.view().feed.some((f) => f.kind === 'done'));
  // Sam ticks one off: friends hear about it once it settles.
  sam.local.todos = packTodos(['Email the TA'], ['Problem set 4', 'Read chapter 3']);
  await everyoneTicks(people);
  clock.now += SETTLE_MS + 1000;
  await everyoneTicks(people);
  const feed = grace.crew.view().feed.filter((f) => f.kind === 'done').map((f) => f.text);
  assert.deepEqual(feed, ['Sam finished “Problem set 4”.']);
  assert.deepEqual(grace.crew.view().members.find((m) => m.name === 'Sam')!.todos?.open, ['Email the TA']);
  // Grace doesn't share hers: nothing about her list goes out.
  assert.equal(sam.crew.view().members.find((m) => m.name === 'Grace')!.todos, undefined);
});

test("today's numbers: minutes locked in (the live session included), done counts, and a fresh start each day", async () => {
  const { clock, people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  // 30 focused minutes today, 20 of them in the session going on now (stats hold it once).
  sam.local.state = 'locked';
  sam.local.sessionMin = 20;
  sam.local.stats = { ...STATS, todayMin: 50, doneToday: 4, openTodos: 2 };
  await everyoneTicks(people);
  const seen = () => grace.member(sam.crew.me);
  assert.equal(seen().lockedToday, 50, 'not 70: the running session counts once');
  assert.equal(seen().stats.doneToday, 4);
  assert.equal(seen().stats.openTodos, 2);
  clock.now += 2 * 60_000;
  assert.equal(seen().lockedToday, 52, 'the session keeps counting between updates');
  // Locked in, Sam's numbers go out every 10 minutes; in between, friends fill in the minutes.
  sam.local.stats = { ...sam.local.stats, todayMin: 60 };
  clock.now += LOCKED_HEARTBEAT_MS - 2 * 60_000 + 1000;
  await everyoneTicks(people);
  assert.equal(seen().stats.todayMin, 60);
  assert.equal(seen().lockedToday, 60);
  clock.now += 20 * 60_000;
  assert.equal(seen().lockedToday, 71, 'filled in for 11 minutes at most');
  sam.local.stats = { ...sam.local.stats, todayMin: 60 };
  // Finishing something is news (once it settles), even without sharing titles.
  sam.local.stats = { ...sam.local.stats, doneToday: 5, openTodos: 1 };
  sam.local.state = 'free';
  sam.local.sessionMin = undefined;
  sam.local.stats.todayMin = 60;
  await everyoneTicks(people);
  assert.equal(seen().stats.doneToday, 5);
  assert.equal(seen().lockedToday, 60);
  // Tomorrow, before Sam says anything: zeros, not yesterday's numbers.
  clock.now = new Date('2026-10-27T09:00:00').getTime();
  assert.equal(seen().lockedToday, 0);
  assert.equal(seen().stats.doneToday, 0);
  // Mine: what my stats say (they hold the session going on, live).
  grace.local.state = 'locked';
  grace.local.sessionMin = 15;
  grace.local.stats = { ...STATS, todayMin: 55 };
  assert.equal(grace.crew.view().members[0].lockedToday, 55);
});

/** A hub that answers like ntfy.sh: 250 messages a day for everyone on one connection. */
function limited(hub: Hub, limit: number) {
  let used = 0;
  const resetAt = hub.clock.now + 24 * 3600_000;
  return {
    get used() {
      return used;
    },
    wrap(relay: ReturnType<Hub['relay']>) {
      const publish = relay.publish.bind(relay);
      relay.publish = async (t, text) => {
        if (used >= limit) return false; // 429
        used++;
        return publish(t, text);
      };
      relay.quota = async () => ({ limit, remaining: Math.max(0, limit - used), resetAt });
      return relay;
    },
  };
}

test("a whole day on one Wi-Fi: a team of five fits in ntfy.sh's 250 messages", async () => {
  const clock = { now: new Date('2026-11-30T08:00:00').getTime() };
  const hub = new Hub(clock);
  const wifi = limited(hub, 250);
  const names = ['Grace', 'Sam', 'Lee', 'Ana', 'Kai'];
  const people = names.map((n) => {
    const relay = wifi.wrap(hub.relay());
    const settings: CrewSettings = { ...DEFAULT_CREW, name: n };
    let data: CrewData | null = null;
    const local: LocalStatus = { state: 'free', since: clock.now, stats: { ...STATS } };
    const crew = new Crew({ settings: () => settings, saveSettings: (p) => Object.assign(settings, p), relay, load: () => data, save: (d) => (data = structuredClone(d)), local: () => local, onBomb: () => 'hit', onChange: () => undefined, log: () => undefined, now: () => clock.now });
    relay.bind((m) => crew.receive(m), (on) => crew.setConnection(on));
    return { crew, settings, local };
  });
  const code = people[0].crew.create('Team', 'Grace');
  for (const p of people.slice(1)) p.crew.join(code, p.settings.name);
  // Ten hours at the desk, ticking every 5 seconds like the app: each person locks in for two
  // 50-minute sessions, drifts now and then, steps away for lunch, and ticks off to-dos.
  const states = (min: number, i: number): LocalStatus['state'] => {
    const m = (min + i * 37) % 300;
    if (min >= 240 && min < 300) return 'away';
    if (m < 50 || (m >= 150 && m < 200)) return 'locked';
    if (m % 47 < 3) return 'drifting';
    return 'free';
  };
  for (let s = 0; s < 10 * 3600; s += 5) {
    clock.now += 5000;
    const min = Math.floor(s / 60);
    people.forEach((p, i) => {
      p.local.state = states(min, i);
      p.local.stats = { ...STATS, todayMin: min, doneToday: Math.floor(min / 90), openTodos: 6 - Math.floor(min / 90) };
      p.crew.tick();
    });
    if (s % 60 === 0) await flush();
  }
  await flush();
  console.log(`# five people, ten hours: ${wifi.used} messages`);
  assert.ok(wifi.used <= 250, `used ${wifi.used} messages`);
  // And nobody looks offline at the end of the day.
  const seen = people[0].crew.view().members.filter((m) => !m.me);
  assert.deepEqual(seen.map((m) => m.state).filter((s) => s === 'offline'), []);
});

test('the relay says no (the daily limit): Lock In waits longer each time instead of asking every few seconds', async () => {
  const { clock, hub, people } = crewOf('Grace', 'Sam');
  const [grace] = people;
  await everyoneTicks(people);
  let refused = 0;
  const relay = (grace.crew as unknown as { d: { relay: ReturnType<Hub['relay']> } }).d.relay;
  relay.publish = async () => {
    refused++;
    return false;
  };
  grace.local.state = 'locked';
  // Five minutes of ticks every 5 seconds: a handful of tries, not sixty.
  for (let i = 0; i < 60; i++) {
    grace.crew.tick();
    await flush();
    clock.now += 5000;
  }
  assert.ok(refused >= 2 && refused <= 6, `tried ${refused} times`);
  void hub;
});

test('bombs and "last seen" go by the relay\'s clock, so a Mac whose clock is off still gets hit', async () => {
  const { clock, people } = crewOf('Grace', 'Sam');
  const [grace, sam] = people;
  await everyoneTicks(people);
  // Grace's Mac is 10 minutes slow: by her clock, the bomb is old news.
  const real = clock.now;
  const slow = (grace.crew as unknown as { d: { now: () => number } }).d;
  slow.now = () => clock.now - 10 * 60_000;
  assert.equal((await grace.crew.throwBomb(sam.crew.me, 'focus')).ok, true);
  await flush();
  assert.deepEqual(sam.bombs.map((b) => b.insult), ['focus']);
  // And she isn't shown offline just because her clock says she spoke long ago.
  clock.now = real + 30 * 60_000;
  slow.now = () => clock.now - 10 * 60_000;
  grace.crew.tick();
  await flush();
  void HEARTBEAT_MS;
  assert.notEqual(sam.member(grace.crew.me).state, 'offline');
});
