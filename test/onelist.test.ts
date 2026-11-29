// One list: the whole flow through the to-do manager (what the app does), with a real Excel file.
// Your Lock In list joins the sheet when you connect it; everything you add, tick, or tell the
// coach lands in the sheet; stopping brings the list back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { TodoManager } from '../src/main/todos/manager';
import { readXlsxBook } from '../src/main/todos/sheet';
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

/** A workbook someone already keeps: a Tasks tab with a Status column. */
function workbook(rows: string[][]): Uint8Array {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, c) => `<c r="${String.fromCharCode(65 + c)}${i + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join('')}</row>`).join('');
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Tasks" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`),
  });
}

test('one list: your Lock In list joins the sheet, and everything after lands in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lockin-onelist-'));
  try {
    const store = memStore();
    let settings: Settings = structuredClone(DEFAULT_SETTINGS);
    settings.todo.provider = 'builtin';
    const m = new TodoManager(store, () => settings, () => undefined, () => undefined);
    // Written in the Lock In list before any sheet was connected.
    await m.add('Send the investor update');
    await m.add('Book the offsite');

    // Connect a sheet you already keep, using its own tab (this is how sheets were set up before).
    const path = join(dir, 'Planner.xlsx');
    writeFileSync(path, workbook([['Task', 'Status'], ['Hire a designer', '']]));
    settings = { ...settings, todo: { ...settings.todo, provider: 'sheet', sheet: { ...settings.todo.sheet, kind: 'file', path, tab: 'Tasks', own: false } } };
    await m.refresh(true);
    const tasks = () => readXlsxBook(new Uint8Array(readFileSync(path))).table('Tasks');
    assert.deepEqual(tasks().map((r) => r[0]), ['Task', 'Hire a designer', 'Send the investor update', 'Book the offsite'], 'the Lock In list is in the sheet now');
    assert.deepEqual(m.summary().sheet && { held: m.summary().sheet!.held, writable: m.summary().sheet!.writable }, { held: 0, writable: true });

    // Typed in Lock In (the To-dos page, the menu bar, the phone and the coach all come here).
    await m.add('Call the bank');
    assert.equal(tasks()[4][0], 'Call the bank');

    // Ticked in Lock In: the Status cell says so.
    const bank = m.openRanked().find((t) => t.title === 'Call the bank')!;
    await m.complete(bank.id);
    assert.equal(tasks()[4][1], 'Done');

    // Told the coach about something that wasn't on the list: in the sheet, ticked.
    const r = await m.logDone('I renewed my passport', 'said');
    assert.deepEqual(r.added, ['Renewed my passport']);
    assert.deepEqual(tasks()[5], ['Renewed my passport', 'Done']);
    assert.ok(m.doneToday().some((d) => d.title === 'Call the bank'));
    assert.ok(m.doneToday().some((d) => d.title === 'Renewed my passport'));

    // Reading again doesn't add the Lock In list a second time.
    await m.refresh(true);
    assert.equal(tasks().length, 6);

    // Stop using the sheet: the open to-dos come back to the Lock In list.
    await m.disconnectSheet();
    settings = { ...settings, todo: { ...settings.todo, provider: 'builtin' } };
    await m.refresh(true);
    assert.deepEqual(m.openRanked().map((t) => t.title).sort(), ['Book the offsite', 'Hire a designer', 'Send the investor update']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
