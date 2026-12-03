// Adding a to-do with a Google Sheet connected: it shows up straight away, and the sheet gets it in
// the background (adding used to wait for three trips to Google, several seconds).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { appsScript } from '../src/main/todos/sheet';
import { ownTabName } from '../src/main/todos/template';
import { TodoManager } from '../src/main/todos/manager';
import { DEFAULT_SETTINGS } from '../src/main/settings';
import type { Store } from '../src/main/store';
import type { Settings } from '../src/shared/types';

/** Lock In's data folder, in memory (the real Store needs Electron). */
function memStore(): Store {
  const json = new Map<string, unknown>();
  const logs = new Map<string, unknown[]>();
  return {
    readJson: <T>(name: string, fallback: T) => (json.has(name) ? (structuredClone(json.get(name)) as T) : fallback),
    writeJson: (name: string, v: unknown) => void json.set(name, structuredClone(v)),
    append: (name: string, e: unknown) => void logs.set(name, [...(logs.get(name) ?? []), e]),
    readLog: <T>(name: string) => (logs.get(name) ?? []) as T[],
    getKey: () => '',
  } as unknown as Store;
}

type V = string | number | boolean | Date;

/** Just enough of Google Sheets for the connector: tabs of cells, checkboxes, validation. */
class FakeSheet {
  rows: V[][] = [];
  boxes = new Set<string>();
  frozen = 0;
  rules: unknown[] = [];
  constructor(public name: string, public maxRows = 1000) {}
  getName() {
    return this.name;
  }
  getMaxRows() {
    return this.maxRows;
  }
  cell(r: number, c: number): V {
    return this.rows[r]?.[c] ?? '';
  }
  put(r: number, c: number, v: V) {
    while (this.rows.length <= r) this.rows.push([]);
    while (this.rows[r].length <= c) this.rows[r].push('');
    this.rows[r][c] = v;
  }
  /** Like Google: the data range runs to the last row and column with anything in them (FALSE counts). */
  getDataRange() {
    const h = Math.max(1, ...this.rows.map((r, i) => (r.some((v) => v !== '') ? i + 1 : 0)));
    const w = Math.max(1, ...this.rows.map((r) => r.reduce((n: number, v, i) => (v !== '' ? i + 1 : n), 0)));
    return { getValues: () => Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => this.cell(r, c))) };
  }
  getRange(row: number, col: number, nr = 1, nc = 1) {
    const sh = this;
    const cells = () => Array.from({ length: nr }, (_, r) => Array.from({ length: nc }, (_, c) => [row - 1 + r, col - 1 + c] as const));
    const range = {
      setValues(vals: V[][]) {
        vals.forEach((rv, r) => rv.forEach((v, c) => sh.put(row - 1 + r, col - 1 + c, v)));
        return range;
      },
      setValue(v: V) {
        sh.put(row - 1, col - 1, v);
        return range;
      },
      insertCheckboxes() {
        for (const line of cells()) for (const [r, c] of line) {
          sh.boxes.add(`${r}:${c}`);
          sh.put(r, c, false);
        }
        return range;
      },
      getDataValidation() {
        return sh.boxes.has(`${row - 1}:${col - 1}`) ? { getCriteriaType: () => 'CHECKBOX' } : null;
      },
      setFontWeight: () => range,
      setBackground: () => range,
      setDataValidation: () => range,
      setNumberFormat: () => range,
    };
    return range;
  }
  setFrozenRows(n: number) {
    this.frozen = n;
  }
  setTabColor() {}
  setColumnWidth() {}
  setConditionalFormatRules(r: unknown[]) {
    this.rules = r;
  }
}

function fakeGoogle(tabs: FakeSheet[]) {
  const chain = (): Record<string, unknown> => new Proxy({}, { get: (_t, k) => (k === 'build' ? () => ({}) : () => chain()) });
  const ctx = createContext({
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheets: () => tabs,
        insertSheet: (name: string) => {
          const s = new FakeSheet(name);
          tabs.push(s);
          return s;
        },
      }),
      newDataValidation: chain,
      newConditionalFormatRule: chain,
      DataValidationCriteria: { CHECKBOX: 'CHECKBOX' },
    },
    ContentService: { createTextOutput: (t: string) => ({ setMimeType: () => ({ text: t }) }), MimeType: { JSON: 'json' } },
    LockService: { getDocumentLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
  });
  return ctx;
}

/** Lock In's requests, answered by the pasted script (JSON in and out, like the real web app). */
function serve(ctx: ReturnType<typeof fakeGoogle>): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const out = init?.method === 'POST'
      ? (ctx.doPost as (e: unknown) => { text: string })({ postData: { contents: String(init.body) } })
      : (ctx.doGet as (e: unknown) => { text: string })({ parameter: Object.fromEntries(new URL(String(url)).searchParams) });
    // Dates come back as strings over the wire.
    return new Response(out.text, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}


const until = async (fn: () => boolean, ms = 8000, what = '') => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('adding to a Google Sheet is instant; the sheet catches up, and nothing added meanwhile is lost', async () => {
  const tabs = [new FakeSheet('Roadmap')];
  const ctx = fakeGoogle(tabs);
  runInContext(appsScript('s3cret'), ctx);
  const google = serve(ctx);
  let trips = 0;
  const real = globalThis.fetch;
  // Each trip to Google takes a while, like the real thing.
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    trips++;
    await new Promise((r) => setTimeout(r, 400));
    return google(url, init);
  }) as typeof fetch;
  try {
    let settings: Settings = structuredClone(DEFAULT_SETTINGS);
    settings = { ...settings, todo: { ...settings.todo, provider: 'sheet', sheet: { ...settings.todo.sheet, url: 'https://script.google.com/macros/s/AKfycbTEST/exec', token: 's3cret', own: true, tab: ownTabName('Grace') } } };
    let changed = 0;
    const m = new TodoManager(memStore(), () => settings, () => undefined, () => undefined, () => undefined, () => changed++);
    await m.refresh(true);
    const mine = () => tabs.find((t) => t.name === ownTabName('Grace'))!;
    const titles = () => mine().rows.slice(1).map((r) => r[1]).filter(Boolean);

    let t0 = Date.now();
    assert.equal(await m.add('Book the offsite'), true);
    assert.ok(Date.now() - t0 < 150, `took ${Date.now() - t0} ms`);
    assert.deepEqual(m.openRanked().map((t) => t.title), ['Book the offsite'], 'on the list at once');
    // A second one while the first is still on its way to Google.
    t0 = Date.now();
    await m.add('Call the bank');
    assert.ok(Date.now() - t0 < 150, `took ${Date.now() - t0} ms`);
    assert.deepEqual(m.openRanked().map((t) => t.title).sort(), ['Book the offsite', 'Call the bank']);

    await until(() => titles().length === 2, 10_000, 'both in the sheet');
    assert.deepEqual(titles().sort(), ['Book the offsite', 'Call the bank'], 'each once');
    await until(() => changed > 0 && m.openRanked().every((t) => !t.id.startsWith('new:')), 10_000, 'the list reads them back from the sheet');

    // Ticking one off is instant too, even with an id from before it reached the sheet.
    const before = trips;
    t0 = Date.now();
    assert.equal(await m.complete(m.openRanked().find((t) => t.title === 'Call the bank')!.id), true);
    assert.ok(Date.now() - t0 < 150, `took ${Date.now() - t0} ms`);
    assert.deepEqual(m.openRanked().map((t) => t.title), ['Book the offsite']);
    assert.ok(m.doneToday().some((t) => t.title === 'Call the bank'));
    await until(() => mine().rows.some((r) => r[1] === 'Call the bank' && r[0] === true), 10_000, 'ticked in the sheet');
    assert.ok(trips > before);
    assert.deepEqual(titles().sort(), ['Book the offsite', 'Call the bank'], 'no copies');
  } finally {
    globalThis.fetch = real;
  }
});

test('a tick from a list drawn before the new to-do reached the sheet still lands on its row', async () => {
  const tabs = [new FakeSheet('Roadmap')];
  const ctx = fakeGoogle(tabs);
  runInContext(appsScript('s3cret'), ctx);
  const google = serve(ctx);
  const real = globalThis.fetch;
  globalThis.fetch = google;
  try {
    let settings: Settings = structuredClone(DEFAULT_SETTINGS);
    settings = { ...settings, todo: { ...settings.todo, provider: 'sheet', sheet: { ...settings.todo.sheet, url: 'https://script.google.com/macros/s/AKfycbTEST/exec', token: 's3cret', own: true, tab: ownTabName('Grace') } } };
    const m = new TodoManager(memStore(), () => settings, () => undefined, () => undefined);
    await m.refresh(true);
    await m.add('Renew the passport');
    const stale = m.openRanked()[0].id;
    assert.match(stale, /^new:/);
    await m.refresh(true);
    await m.refresh(true);
    assert.equal(await m.complete(stale), true);
    await until(() => tabs[1].rows.some((r) => r[1] === 'Renew the passport' && r[0] === true), 5000, 'ticked in the sheet');
    assert.deepEqual(m.openRanked(), []);
  } finally {
    globalThis.fetch = real;
  }
});
