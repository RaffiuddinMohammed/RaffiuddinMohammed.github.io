// Outage watch: checks the public status pages of major online services and keeps a 30-day incident log.
// Runs every 30 minutes in GitHub Actions (outages.yml). Writes src/_data/outages.json.
// Prints "changed" or "unchanged" so the workflow only commits when something actually moved.
import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fastly as fastlyStatus } from './fastly.mjs';
import { sources } from './outage-sources.mjs';

const run = promisify(execFile);
const FILE = new URL('../src/_data/outages.json', import.meta.url);
const KEEP_DAYS = 30;
const since = Date.now() - KEEP_DAYS * 864e5;

async function curl(url) {
  const { stdout } = await run('curl', ['-sSfL', '--max-time', '30', '--retry', '2', '-A', 'Mozilla/5.0 (outage-watch)', url],
    { maxBuffer: 20 * 1024 * 1024, encoding: 'buffer' });
  return stdout;
}

async function get(url) {
  const { stdout } = await run('curl', ['-sSfL', '--max-time', '30', '--retry', '2', '-A', 'Mozilla/5.0 (outage-watch)', url],
    { maxBuffer: 20 * 1024 * 1024 });
  return JSON.parse(stdout);
}

let prev = {};
try { prev = JSON.parse(await readFile(FILE)); } catch {}
const now = new Date().toISOString();

// What each status page says, and how it is read, lives in outage-sources.mjs (shared with the live Worker)
const all = sources({ getJSON: get, getBytes: async (url) => new Uint8Array(await curl(url)), fastly: fastlyStatus, since });
const names = all.map(([n]) => n);
const jobs = all.map(([, job]) => job());
const results = await Promise.allSettled(jobs);

const services = [], incidents = [];
let tracked = (prev.tracked ?? []).filter((t) => !t.end || Date.parse(t.end) > since); // our own log for M365, AWS + Slack
results.forEach((r, i) => {
  const name = names[i];
  if (r.status === 'rejected') {
    console.warn(`✗ ${name}: ${r.reason.message.split('\n')[0]} — keeping previous`);
    const old = prev.services?.find((s) => s.name === name);
    if (old) services.push({ ...old, stale: true });
    incidents.push(...(prev.incidents ?? []).filter((x) => x.service === name)); // duplicates of tracked ones are removed below
    return;
  }
  const v = r.value;
  services.push(v.service);
  if (v.incidents) incidents.push(...v.incidents);
  if (v.active) {
    const key = (x) => `${x.service}|${x.title}`;
    const live = new Set(v.active.map(key));
    for (const a of v.active) if (!tracked.some((t) => key(t) === key(a) && !t.end)) tracked.push({ ...a, start: now, end: null });
    tracked = tracked.map((t) => (t.service === name && !t.end && !live.has(key(t)) ? { ...t, end: now } : t));
  }
  console.log(`✓ ${name}: ${v.service.level}`);
});
incidents.push(...tracked);
services.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })); // A–Z on the page, case-insensitive (npm sits under N)

// dedupe (a failed source re-adds its previous incidents), newest first
const seen = new Set();
const log = incidents.filter((x) => { const k = `${x.service}|${x.title}|${x.start}`; return !seen.has(k) && seen.add(k); })
  .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));

const out = { services, incidents: log, tracked };
const changed = JSON.stringify(out) !== JSON.stringify({ services: prev.services, incidents: prev.incidents, tracked: prev.tracked });
await writeFile(FILE, JSON.stringify({ checked: now, ...out }, null, 2));

// Level changes since the last check, for scripts/notify-telegram.mjs. A source that failed keeps its
// previous level (above), so a flaky fetch never reads as an outage or a recovery.
if (process.env.OUTAGE_ALERTS_FILE) {
  const alerts = services.flatMap((s) => {
    const was = prev.services?.find((p) => p.name === s.name)?.level;
    return was && was !== s.level ? [{ name: s.name, from: was, to: s.level, note: s.note, url: s.url }] : [];
  });
  await writeFile(process.env.OUTAGE_ALERTS_FILE, JSON.stringify(alerts, null, 2));
}
console.log(changed ? 'changed' : 'unchanged');
