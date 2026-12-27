/**
 * Seasonal themes suite: the schedule (fixed dates, Easter and Farmers' Day
 * worked out each year, Eids only once confirmed), one theme at a time, the
 * public endpoint (no database read per view), preview, who may change it,
 * and the Eid reminder.
 *
 *   npm run test:themes --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_APPEARANCE_SETTINGS as D,
  activeTheme,
  easterSunday,
  eidsToConfirm,
  farmersDay,
  publicTheme,
  type AppearanceSettings,
} from '@profjero/shared';
import { createHarness, finish, section, step } from './harness';
import { clearPublicMemo } from '../src/lib/publicMemo';
import { resetSettingsCache } from '../src/services/settings';

const h = await createHarness();
const { cloud, call } = h;
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('fin', 'finance');
const root = await h.token('root', 'root@ops.example');
const fin = await h.token('fin', 'fin@ops.example');
const day = (s: string) => s.slice(0, 10);
const at = (s: AppearanceSettings, iso: string) => activeTheme(s, new Date(iso))?.id ?? null;
const fresh = () => {
  resetSettingsCache();
  clearPublicMemo();
};

section('Schedule');

await step('Easter and Farmers\' Day are worked out for each year', async () => {
  assert.equal(day(easterSunday(2026).toISOString()), '2026-04-05');
  assert.equal(day(easterSunday(2027).toISOString()), '2027-03-28');
  assert.equal(day(easterSunday(2028).toISOString()), '2028-04-16');
  assert.equal(day(farmersDay(2026).toISOString()), '2026-12-04');
  assert.equal(day(farmersDay(2027).toISOString()), '2027-12-03');
  assert.equal(day(farmersDay(2028).toISOString()), '2028-12-01');
  assert.equal(at(D, '2027-03-26T08:00:00Z'), 'easter', 'Good Friday');
  assert.equal(at(D, '2027-03-29T20:00:00Z'), 'easter', 'Easter Monday');
  assert.equal(at(D, '2027-03-30T00:00:00Z'), null);
});

await step('Christmas runs 1–31 December, New Year from midnight on 31 December to 5 January', async () => {
  assert.equal(at(D, '2026-11-30T23:59:59Z'), null);
  assert.equal(at(D, '2026-12-01T00:00:00Z'), 'christmas');
  assert.equal(at(D, '2026-12-26T12:00:00Z'), 'christmas');
  assert.equal(at(D, '2026-12-31T23:59:59Z'), 'christmas');
  assert.equal(at(D, '2027-01-01T00:00:00Z'), 'new_year');
  assert.equal(at(D, '2027-01-05T23:59:59Z'), 'new_year');
  assert.equal(at(D, '2027-01-06T00:00:00Z'), null, 'turns off by itself');
  assert.equal(activeTheme(D, new Date('2026-12-26T12:00:00Z'))!.endsAt, '2026-12-31T23:59:59.999Z');
});

await step('the New Year greeting carries the new year, from the schedule and in a December preview', async () => {
  assert.equal(publicTheme(D, new Date('2027-01-02T10:00:00Z'))!.greeting, 'Happy New Year 2027 from ProfJero Connect!');
  assert.equal(publicTheme(D, new Date('2026-12-27T10:00:00Z'), 'new_year')!.greeting, 'Happy New Year 2027 from ProfJero Connect!');
  const custom = { ...D, themes: { ...D.themes, new_year: { ...D.themes.new_year, greeting: 'Cheers to {year}!' } } };
  assert.equal(publicTheme(custom, new Date('2027-01-03T10:00:00Z'))!.greeting, 'Cheers to 2027!');
});

await step('only one theme at a time: Farmers\' Day shows on its day inside Christmas', async () => {
  assert.equal(at(D, '2026-12-03T12:00:00Z'), 'christmas');
  assert.equal(at(D, '2026-12-04T12:00:00Z'), 'farmers');
  assert.equal(at(D, '2026-12-05T12:00:00Z'), 'christmas');
});

await step('national days use their fixed dates; a switched-off theme never shows', async () => {
  assert.equal(at(D, '2027-03-06T09:00:00Z'), 'independence');
  assert.equal(at(D, '2027-07-01T09:00:00Z'), 'republic');
  assert.equal(at(D, '2027-08-04T09:00:00Z'), 'founders');
  const off: AppearanceSettings = { ...D, themes: { ...D.themes, independence: { ...D.themes.independence, enabled: false } } };
  assert.equal(at(off, '2027-03-06T09:00:00Z'), null);
});

await step('an Eid shows only once its date is confirmed; the reminder comes 3 weeks before', async () => {
  assert.equal(at(D, '2027-03-10T09:00:00Z'), null, 'not confirmed: no theme');
  const confirmed: AppearanceSettings = { ...D, eidDates: { '2027': { eid_fitr: '2027-03-09', eid_adha: null } } };
  assert.equal(at(confirmed, '2027-03-09T09:00:00Z'), 'eid_fitr');
  assert.equal(at(confirmed, '2027-03-10T09:00:00Z'), 'eid_fitr', 'and the day after');
  assert.deepEqual(eidsToConfirm(D, new Date('2027-02-10T00:00:00Z')), [], 'too early to remind');
  const due = eidsToConfirm(D, new Date('2027-02-20T00:00:00Z'));
  assert.equal(due.length, 1);
  assert.equal(due[0].id, 'eid_fitr');
  assert.deepEqual(eidsToConfirm(confirmed, new Date('2027-02-20T00:00:00Z')), [], 'confirmed: no reminder');
});

await step('"always" shows one theme whatever the date; "off" shows none', async () => {
  assert.equal(at({ ...D, mode: 'always', alwaysTheme: 'valentine' }, '2027-06-10T09:00:00Z'), 'valentine');
  assert.equal(at({ ...D, mode: 'off' }, '2026-12-25T09:00:00Z'), null);
});

section('Public endpoint');

await step('GET /public/theme gives today\'s theme from the settings cache, with no database read per view', async () => {
  fresh();
  const first = await call('GET', '/public/theme');
  assert.equal(first.status, 200);
  const expected = activeTheme(D, new Date())?.id ?? null;
  assert.equal(first.body.theme?.id ?? null, expected);
  const reads0 = cloud.firestoreCalls;
  const again = await call('GET', '/public/theme');
  assert.equal(again.status, 200);
  assert.equal(cloud.firestoreCalls, reads0, 'served from cache');
  assert.match(String(again.headers.get('cache-control')), /max-age=300/);
});

await step('?preview= shows any theme for whoever opens it, never cached; a bad name is ignored', async () => {
  const p = await call('GET', '/public/theme?preview=independence');
  assert.equal(p.body.theme.id, 'independence');
  assert.equal(p.body.theme.greeting, 'Happy Independence Day, Ghana!');
  assert.equal(p.headers.get('cache-control'), 'no-store');
  const bad = await call('GET', '/public/theme?preview=<script>');
  assert.equal(bad.status, 200);
  assert.notEqual(bad.body.theme?.id, '<script>');
});

section('Admin');

await step('admins save the schedule, greeting and Eid dates; it shows on the site; the change is audited', async () => {
  const s = (await call('GET', '/admin/settings', { token: root })).body;
  assert.equal(s.canEdit.appearance, true);
  assert.equal(s.settings.appearance.mode, 'schedule', 'defaults: follow the schedule');
  const body = {
    ...s.settings.appearance,
    mode: 'always',
    alwaysTheme: 'republic',
    themes: { ...s.settings.appearance.themes, republic: { ...s.settings.appearance.themes.republic, greeting: 'Happy Republic Day from all of us!' } },
    eidDates: { '2027': { eid_fitr: '2027-03-09', eid_adha: null } },
  };
  const put = await call('PUT', '/admin/settings/appearance', { token: root, body });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  fresh();
  const pub = await call('GET', '/public/theme');
  assert.equal(pub.body.theme.id, 'republic');
  assert.equal(pub.body.theme.greeting, 'Happy Republic Day from all of us!');
  const audit = cloud.list('auditLogs').filter((a) => JSON.stringify(a.data).includes('appearance'));
  assert.ok(audit.length >= 1, 'audited');
});

await step('bad input is refused: unknown theme, impossible dates, too many days', async () => {
  const s = (await call('GET', '/admin/settings', { token: root })).body.settings.appearance;
  for (const bad of [
    { ...s, alwaysTheme: 'halloween' },
    { ...s, eidDates: { '2027': { eid_fitr: '9 March', eid_adha: null } } },
    { ...s, themes: { ...s.themes, christmas: { ...s.themes.christmas, before: 400 } } },
  ]) {
    const r = await call('PUT', '/admin/settings/appearance', { token: root, body: bad });
    assert.equal(r.status, 400);
  }
});

await step('finance can see the setting but not change it', async () => {
  const s = (await call('GET', '/admin/settings', { token: fin })).body;
  assert.equal(s.canEdit.appearance, false);
  const r = await call('PUT', '/admin/settings/appearance', { token: fin, body: s.settings.appearance });
  assert.equal(r.status, 403);
});

await step('turning themes off removes the decorations from the site', async () => {
  const s = (await call('GET', '/admin/settings', { token: root })).body.settings.appearance;
  assert.equal((await call('PUT', '/admin/settings/appearance', { token: root, body: { ...s, mode: 'off' } })).status, 200);
  fresh();
  assert.equal((await call('GET', '/public/theme')).body.theme, null);
});

finish('Themes');
