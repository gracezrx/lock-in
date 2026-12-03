// Connects the chosen to-do provider, refreshes it every two minutes, and feeds the watchdog.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { basename } from 'node:path';
import type { SheetPreview, Settings, SheetSettings, Task, TodoProviderId, TodoSummary } from '../../shared/types';
import { TODO_PROVIDERS } from '../../shared/templates';
import type { Store } from '../store';
import { dayKey } from './day';
import { DoneLog, type DoneEntry } from './donelog';
import { bestMatch, splitDone } from './match';
import { BuiltinProvider, RemindersProvider, ThingsProvider, TodoistProvider, rankTasks, type TodoProvider, type TodoSnapshot } from './providers';
import { SheetProvider, appsScript, canWrite, googleSheetId, sheetMode, type TrackState } from './sheet';
import { localDate } from './day';
import { ownTabName, type TemplateRow } from './template';
import { TodoWatchdog, type WatchEvent, type WatchState } from './watchdog';

const REFRESH_MS = 120_000;

export class TodoManager {
  readonly builtin: BuiltinProvider;
  watchdog: TodoWatchdog;
  error?: string;
  private provider: TodoProvider | null = null;
  private providerKey = '';
  private lastFetch = 0;
  private fetching = false;
  private inflight: Promise<void> | null = null;
  private lastSave = 0;
  /** Your full name and Mac account name, used to find your tab and your rows in shared sheets. */
  private me: string[] = [];
  /** Everything finished, for good (Done today, the daily export). */
  readonly doneLog: DoneLog;

  constructor(
    private store: Store,
    private settings: () => Settings,
    private onEvents: (events: WatchEvent[]) => void,
    private log: (m: string) => void,
    /** Keeps a copy of a spreadsheet before Lock In first changes it. */
    private backup: (path: string) => void = () => undefined,
    /** The list changed in the background (a sheet caught up). */
    private onChange: () => void = () => undefined,
  ) {
    this.builtin = new BuiltinProvider(
      () => store.readJson('todos.json', []),
      (t) => store.writeJson('todos.json', t),
    );
    this.doneLog = new DoneLog({ append: (e) => store.append('done-log.ndjson', e), read: () => store.readLog<DoneEntry>('done-log.ndjson', 40_000_000) });
    const saved = store.readJson<WatchState | null>('activity.json', null);
    this.watchdog = new TodoWatchdog(saved, Date.now(), settings().todo, (open) => rankTasks(open)[0]);
    try {
      this.me = [userInfo().username];
    } catch {
      /* no account name */
    }
    if (process.platform === 'darwin') {
      execFile('id', ['-F'], { timeout: 3000 }, (err, out) => {
        const full = String(out ?? '').trim();
        if (!err && full) this.me = [full, ...this.me];
      });
    }
  }

  private current(): TodoProvider | null {
    const t = this.settings().todo;
    const key = `${t.provider}|${t.remindersList}|${t.remindersScope}|${t.thingsList}|${t.todoistFilter}|${JSON.stringify(t.sheet)}`;
    if (key !== this.providerKey) {
      this.providerKey = key;
      this.error = undefined;
      this.lastFetch = 0;
      const cfg = () => this.settings().todo;
      const p: Record<TodoProviderId, TodoProvider | null> = {
        none: null,
        builtin: this.builtin,
        reminders: new RemindersProvider(cfg),
        things: new ThingsProvider(cfg),
        todoist: new TodoistProvider(cfg, () => this.store.getKey('todoist')),
        sheet: this.sheetProvider(() => this.settings().todo.sheet),
      };
      this.provider = p[t.provider];
    }
    return this.provider;
  }

  /** A spreadsheet provider; finished-row tracking is kept per sheet so switching sheets starts fresh. */
  sheetProvider(cfg: () => SheetSettings): SheetProvider {
    const source = () => {
      const c = cfg();
      return c.kind === 'google' ? c.url.trim() : `${c.path}|${c.tab}`;
    };
    return new SheetProvider({
      cfg,
      loadState: () => {
        const saved = this.store.readJson<{ source: string; state: TrackState } | null>('sheet-state.json', null);
        return saved && saved.source === source() ? saved.state : null;
      },
      saveState: (state) => this.store.writeJson('sheet-state.json', { source: source(), state }),
      me: () => this.me,
      seed: () => this.builtinOpen(),
      backup: (path) => this.backupOnce(path),
    });
  }

  private backedUp = new Set<string>();

  /** One copy of each spreadsheet per run, before Lock In first writes to it. */
  private backupOnce(path: string): void {
    if (this.backedUp.has(path)) return;
    this.backedUp.add(path);
    this.backup(path);
  }

  /** Moves your open Lock In list into the sheet the first time it's read. True when some were added. */
  private absorbOnce(p: SheetProvider): boolean {
    const c = this.settings().todo.sheet;
    const key = c.kind === 'google' ? `g:${googleSheetId(c.url) ?? c.url}|${c.tab}` : `f:${c.path}|${c.tab}`;
    const done = this.store.readJson<Record<string, number>>('sheet-merged.json', {});
    if (done[key]) return false;
    const n = p.absorb(this.builtinOpen());
    this.store.writeJson('sheet-merged.json', { ...done, [key]: Date.now() });
    if (n) this.log(`[todos] your Lock In list joined the sheet: ${n} to-do${n === 1 ? '' : 's'}`);
    return n > 0;
  }

  /** Your own tab's name in a spreadsheet: "Lock In · Grace" (your crew name, else your Mac's). */
  ownTab(): string {
    return ownTabName(this.settings().crew.name || this.firstName || this.me[this.me.length - 1] || '');
  }

  /** Lock In's own tab, named for you when it has no name yet. */
  private named(c: SheetSettings): SheetSettings {
    return c.own && !c.tab.trim() && sheetMode(c) !== 'csv' ? { ...c, tab: this.ownTab() } : c;
  }

  /** Your open Lock In to-dos, as rows for a new Lock In tab. */
  builtinOpen(): TemplateRow[] {
    return this.store
      .readJson<(Task & { createdAt?: number })[]>('todos.json', [])
      .filter((t) => !t.completed)
      .map((t) => ({ title: t.title, due: t.due, priority: t.priority, project: t.project, added: t.createdAt ? localDate(t.createdAt) : undefined }));
  }

  /** Setup screen: read a sheet with the given (unsaved) settings and report what was found. */
  async previewSheet(raw: SheetSettings): Promise<SheetPreview> {
    const c = this.named(raw);
    return new SheetProvider({ cfg: () => c, loadState: () => null, saveState: () => undefined, me: () => this.me, seed: () => this.builtinOpen() }).preview();
  }

  /**
   * Connects a spreadsheet to your list: adds Lock In's tab (with your open to-dos) when that's
   * what you picked, then reports what's there. The caller saves the settings when it's ok.
   */
  async connectSheet(raw: SheetSettings): Promise<{ preview: SheetPreview; sheet: SheetSettings }> {
    const c = this.named(raw);
    const p = this.sheetProvider(() => c);
    try {
      await p.ensureOwnTab();
    } catch (e) {
      return { preview: { ...(await p.preview()), ok: false, error: (e as Error).message }, sheet: c };
    }
    return { preview: await p.preview(), sheet: c };
  }

  /**
   * Back to the list kept in Lock In: your open to-dos in the sheet come along (the sheet stays as
   * it is), including any that hadn't made it into the sheet yet.
   */
  async disconnectSheet(): Promise<void> {
    const t = this.settings().todo;
    if (t.provider !== 'sheet') return;
    const open = rankless(this.watchdog.openTasks);
    if (!open.length && this.error) return; // couldn't read the sheet: keep the Lock In list as it was
    await this.builtin.replaceOpen(open.map((x) => ({ title: x.title, due: x.due, priority: x.priority, project: x.project })));
  }

  /** The private Google connector script, with this install's secret (made on first use). */
  connectorScript(save: (token: string) => void): string {
    let token = this.settings().todo.sheet.token;
    if (!token) {
      token = randomUUID().replace(/-/g, '');
      save(token);
    }
    return appsScript(token);
  }

  /** Open tasks, most urgent first. */
  openRanked(): Task[] {
    return rankTasks(this.watchdog.openTasks);
  }

  async refresh(force = false): Promise<void> {
    const p = this.current();
    if (!p) return;
    if (this.inflight) {
      // A forced refresh (after a tick) waits for the read in progress, then reads again.
      if (!force) return;
      await this.inflight.catch(() => undefined);
    }
    if (!force && Date.now() - this.lastFetch < REFRESH_MS) return;
    this.inflight = this.doRefresh(p, force);
    try {
      await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async doRefresh(p: TodoProvider, force: boolean): Promise<void> {
    this.fetching = true;
    try {
      let raw = await p.fetch(Date.now(), force);
      // One list: the first time a sheet is read, your Lock In list joins it (once per sheet).
      if (p instanceof SheetProvider && this.absorbOnce(p)) raw = await p.fetch(Date.now(), true);
      this.error = undefined;
      this.lastFetch = Date.now();
      this.apply(raw);
    } catch (e) {
      this.error = (e as Error).message;
      this.lastFetch = Date.now();
      this.log(`[todos] ${this.error}`);
    } finally {
      this.fetching = false;
    }
  }

  /** A fresh list: Done today, the roast clock and cheers all follow it. */
  private apply(raw: TodoSnapshot): void {
    // Rows you marked "not a task" stay out everywhere.
    const hidden = new Set(this.settings().todo.hidden ?? []);
    const keep = (t: Task) => !hidden.has(hideKey(t.title));
    const snap = hidden.size ? { ...raw, open: raw.open.filter(keep), doneToday: raw.doneToday.filter(keep) } : raw;
    this.recordDone(snap.open, snap.doneToday);
    const events = this.watchdog.onSnapshot(snap, Date.now(), this.settings().todo);
    this.persist(true);
    if (events.length) this.onEvents(events);
  }

  /**
   * After you add, tick, undo or remove something. A Google Sheet takes several seconds to write
   * and read back (adding used to wait for all of it), so the list shows the change straight away
   * and the sheet catches up in the background.
   */
  private async changed(p: TodoProvider): Promise<void> {
    const snap = p instanceof SheetProvider && p.slow ? p.snapshot(Date.now()) : null;
    if (!snap) return this.refresh(true);
    this.apply(snap);
    void this.refresh(true)
      .catch(() => undefined)
      .then(() => this.onChange());
  }

  tick(idleSec: number, dtSec: number, allowed: boolean): void {
    if (!this.current()) return;
    const events = this.watchdog.tick(idleSec, dtSec, Date.now(), this.settings().todo, allowed);
    if (events.length) this.onEvents(events);
    void this.refresh();
    this.persist();
  }

  async complete(id: string): Promise<boolean> {
    const p = this.current();
    if (!p) return false;
    if (p.canComplete === false) throw new Error('This list is read-only from Lock In. Tick it off in the list itself.');
    const ok = await p.complete(id);
    if (ok) await this.changed(p);
    return ok;
  }

  /** Un-tick a task that was ticked in Lock In only (or take back something you told the coach). */
  async undo(id: string): Promise<boolean> {
    if (id.startsWith('said:')) return this.doneLog.remove(id.slice(5));
    const p = this.current();
    if (!p?.undo) return false;
    const ok = await p.undo(id);
    if (ok) await this.changed(p);
    return ok;
  }

  /** Finished today, newest first: ticks in your list or in Lock In, plus things you told the coach. */
  doneToday(): Task[] {
    const said = this.extrasToday().map((e): Task => ({ id: `said:${e.id}`, title: e.title, completed: true, completedAt: e.at, said: true }));
    return [...this.watchdog.doneTasks, ...said].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  }

  private extrasToday(): DoneEntry[] {
    return this.doneLog.onDay(dayKey(Date.now())).filter((e) => e.source === 'said' || e.source === 'typed');
  }

  /** Something got finished outside the list (a deadline): resets the roast clock. */
  noteProgress(): void {
    this.watchdog.progress(this.settings().todo);
    this.persist(true);
  }

  /** Your first name, from your Mac account ('' if unknown). */
  get firstName(): string {
    const full = this.me.find((m) => /\s/.test(m.trim()));
    return full ? full.trim().split(/\s+/)[0] : '';
  }

  /** Where tasks come from, for the export: "Google Sheets: Grace", "Apple Reminders"… */
  listName(): string {
    const t = this.settings().todo;
    const label = TODO_PROVIDERS.find((p) => p.id === t.provider)?.label ?? t.provider;
    if (t.provider === 'sheet') {
      const tab = this.sheetTab() || t.sheet.tab.trim();
      return `${t.sheet.kind === 'google' ? 'Google Sheets' : 'Spreadsheet'}${tab ? `: ${tab}` : ''}`;
    }
    return label;
  }

  private sheetTab(): string {
    return this.provider instanceof SheetProvider ? this.provider.tabName : '';
  }

  /** Writes newly finished list tasks into the done log, and drops ones that were un-ticked. */
  private recordDone(open: Task[], done: Task[]): void {
    const day = dayKey(Date.now());
    const list = this.listName();
    for (const d of done) {
      if (this.doneLog.hasTask(day, d.id)) continue;
      this.doneLog.add({ at: d.completedAt ?? Date.now(), title: d.title, source: d.localOnly ? 'lockin' : 'list', taskId: d.id, project: d.project, list });
    }
    for (const o of open) if (this.doneLog.hasTask(day, o.id)) this.doneLog.removeTask(day, o.id);
  }

  /**
   * Things you said you did ("I sent the deck and called the bank"): ones that match an open
   * task tick it off; the rest go on today's done list as extras. Either way the roast clock resets.
   */
  async logDone(input: string | string[], via: 'said' | 'typed'): Promise<{ ticked: string[]; added: string[]; already: string[] }> {
    const items = (Array.isArray(input) ? input : splitDone(input)).map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 12);
    const ticked: string[] = [];
    const added: string[] = [];
    const already: string[] = [];
    const taken = new Set<string>();
    const open = this.watchdog.openTasks;
    const doneNow = this.doneToday();
    const canTick = this.current()?.canComplete !== false;
    let sheetAdds = 0;
    for (const raw of items) {
      const item = raw[0].toUpperCase() + raw.slice(1);
      // Already ticked off today: nothing to add twice.
      const was = bestMatch(item, doneNow);
      if (was && !bestMatch(item, open, taken)) {
        already.push(was.title);
        continue;
      }
      const m = canTick ? bestMatch(item, open, taken) : null;
      if (m) {
        taken.add(m.id);
        const ok = await this.complete(m.id).catch((e: Error) => {
          this.log(`[todos] tick failed: ${e.message}`);
          return false;
        });
        if (ok) {
          ticked.push(m.title);
          continue;
        }
      }
      // Your list is a spreadsheet: what you did goes in it too, as a ticked row.
      if (this.provider instanceof SheetProvider) {
        if (await this.provider.addDone(item)) sheetAdds++;
        added.push(item);
        continue;
      }
      const dupe = this.extrasToday().some((e) => e.title.toLowerCase() === item.toLowerCase());
      if (!dupe) this.doneLog.add({ at: Date.now(), title: item, source: via, list: 'Told Lock In' });
      added.push(item);
    }
    if (sheetAdds) await this.refresh(true);
    if (ticked.length || added.length) {
      this.watchdog.progress(this.settings().todo);
      this.persist(true);
    }
    return { ticked, added, already };
  }

  /** The title to remember when you mark an open task "not a task". */
  hideKeyFor(id: string): string | null {
    const t = this.watchdog.openTasks.find((x) => x.id === id);
    return t ? hideKey(t.title) : null;
  }

  async add(title: string): Promise<boolean> {
    const p = this.current();
    if (!p || !title.trim()) return false;
    const ok = await p.add(title);
    if (ok) await this.changed(p);
    return ok;
  }

  /** Deletes a to-do from the Lock In list, or one added in Lock In that isn't in your sheet yet. */
  async remove(id: string): Promise<void> {
    if (id.startsWith('new:') && this.provider instanceof SheetProvider) await this.provider.remove(id);
    else await this.builtin.remove(id);
    const p = this.current();
    if (p) await this.changed(p);
  }

  snooze(minutes: number): void {
    this.watchdog.snooze(minutes, Date.now());
  }

  top(): Task | undefined {
    return rankTasks(this.watchdog.openTasks)[0];
  }

  summary(): TodoSummary {
    const t = this.settings().todo;
    const wd = this.watchdog;
    const left = wd.secondsToRoast(t);
    return {
      provider: t.provider,
      connected: t.provider !== 'none' && !this.error && this.lastFetch > 0,
      error: this.error,
      open: wd.openTasks.length,
      overdue: wd.overdueCount(Date.now()),
      doneToday: wd.doneCount + this.extrasToday().length,
      top: this.top()?.title,
      activeMinToday: Math.round(wd.state.activeSec / 60),
      minSinceProgress: Math.round(wd.state.sinceProgressSec / 60),
      nextRoastInMin: left === undefined ? undefined : Math.ceil(left / 60),
      canComplete: this.provider?.canComplete ?? true,
      canAdd: this.provider?.canAdd ?? true,
      tickNote: t.provider === 'sheet' ? this.sheetNote() : undefined,
      hidden: (t.hidden ?? []).length,
      sheet: t.provider === 'sheet' && this.provider instanceof SheetProvider
        ? {
            where: t.sheet.kind === 'file' ? basename(t.sheet.path) : 'your Google Sheet',
            tab: this.provider.tabName || t.sheet.tab,
            writable: canWrite(sheetMode(t.sheet)),
            held: this.provider.held(),
            waiting: this.provider.waiting,
          }
        : undefined,
    };
  }

  /** How your sheet and Lock In are kept in step, when it isn't simply "both ways". */
  private sheetNote(): string | undefined {
    const p = this.provider;
    if (!(p instanceof SheetProvider)) return undefined;
    if (p.waiting) return `${p.waiting} Lock In keeps your new to-dos and ticks until then.`;
    if (!canWrite(sheetMode(this.settings().todo.sheet))) return 'New to-dos and ticks are kept in Lock In; this shared Google link is read-only. Set up the private connector (under Your list) and Lock In writes them into the sheet.';
    if (!p.writesBack) return 'This tab has no done column, so ticks stay in Lock In. New to-dos go into the sheet.';
    return undefined;
  }

  private persist(force = false): void {
    if (!force && Date.now() - this.lastSave < 60_000) return;
    this.lastSave = Date.now();
    this.store.writeJson('activity.json', this.watchdog.state);
  }
}

export const hideKey = (title: string) => title.toLowerCase().replace(/\s+/g, ' ').trim();

/** Open tasks without the ones that were only ever in Lock In twice (same title). */
function rankless(tasks: Task[]): Task[] {
  const seen = new Set<string>();
  return tasks.filter((t) => {
    const k = hideKey(t.title);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
