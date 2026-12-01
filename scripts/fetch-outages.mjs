// Outage watch: checks the public status pages of major online services and keeps a 30-day incident log.
// Runs every 30 minutes in GitHub Actions (outages.yml). Writes src/_data/outages.json.
// Prints "changed" or "unchanged" so the workflow only commits when something actually moved.
import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fastly as fastlyStatus, FASTLY_URL } from './fastly.mjs';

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

// Services on Atlassian Statuspage share one JSON API: current state + their last 50 incidents
const STATUSPAGE = [
  ['GitHub', 'www.githubstatus.com'],
  ['Cloudflare', 'www.cloudflarestatus.com'],
  ['OpenAI', 'status.openai.com'],
  ['Atlassian', 'status.atlassian.com'],
  ['Stripe', 'www.stripestatus.com'],
  ['Reddit', 'www.redditstatus.com'],
  ['Dropbox', 'status.dropbox.com'],
  ['Figma', 'status.figma.com'],
  ['Vercel', 'www.vercel-status.com'],
  ['npm', 'status.npmjs.org'],
  ['DigitalOcean', 'status.digitalocean.com'],
  ['Akamai', 'www.akamaistatus.com'],
  ['Claude', 'status.claude.com'],
  ['Zoom', 'www.zoomstatus.com'],
  ['Discord', 'discordstatus.com'],
  ['Shopify', 'www.shopifystatus.com'],
  ['Twilio', 'status.twilio.com'],
  ['Docker', 'www.dockerstatus.com'],
];

const LEVEL = { none: 'ok', minor: 'minor', major: 'major', critical: 'major', maintenance: 'ok' };

async function statuspage([name, host]) {
  const [sum, inc] = await Promise.all([get(`https://${host}/api/v2/summary.json`), get(`https://${host}/api/v2/incidents.json`)]);
  const open = sum.incidents ?? [];
  return {
    service: { name, level: LEVEL[sum.status.indicator] ?? 'minor', note: open[0]?.name ?? sum.status.description, url: `https://${host}` },
    incidents: (inc.incidents ?? [])
      .filter((i) => Date.parse(i.created_at) > since && i.impact !== 'none')
      .map((i) => ({ service: name, title: i.name, impact: i.impact === 'critical' ? 'major' : i.impact,
        start: i.created_at, end: i.resolved_at ?? null, url: i.shortlink ?? `https://${host}` })),
  };
}

// Google Cloud publishes every incident with start/end
async function google() {
  const all = await get('https://status.cloud.google.com/incidents.json');
  const open = all.filter((i) => !i.end);
  return {
    service: { name: 'Google Cloud', level: open.some((i) => i.severity === 'high') ? 'major' : open.length ? 'minor' : 'ok',
      note: open[0]?.external_desc ?? 'All services operational', url: 'https://status.cloud.google.com' },
    incidents: all.filter((i) => Date.parse(i.begin) > since).map((i) => ({ service: 'Google Cloud', title: i.external_desc,
      impact: i.severity === 'high' ? 'major' : 'minor', start: i.begin, end: i.end ?? null,
      url: `https://status.cloud.google.com/${i.uri ?? ''}` })),
  };
}

// Microsoft 365 and Slack only publish what is happening now, so their history is the log we build ourselves
async function microsoft() {
  const rows = await get('https://status.cloud.microsoft/api/posts/m365Consumer');
  const bad = rows.filter((r) => r.Status && r.Status !== 'Operational');
  return {
    service: { name: 'Microsoft 365', level: bad.some((r) => /outage|interruption/i.test(r.Status)) ? 'major' : bad.length ? 'minor' : 'ok',
      note: bad[0]?.Title || bad[0]?.Status || 'All services operational', url: 'https://status.cloud.microsoft' },
    active: bad.map((r) => ({ service: 'Microsoft 365', title: r.Title || `${r.ServiceDisplayName}: ${r.Status}`,
      impact: /outage|interruption/i.test(r.Status) ? 'major' : 'minor', url: 'https://status.cloud.microsoft', observed: true })),
  };
}

async function slack() {
  const s = await get('https://slack-status.com/api/v2.0.0/current');
  const act = s.active_incidents ?? [];
  return {
    service: { name: 'Slack', level: act.some((i) => i.type === 'outage') ? 'major' : act.length ? 'minor' : 'ok',
      note: act[0]?.title ?? 'All services operational', url: 'https://slack-status.com' },
    active: act.map((i) => ({ service: 'Slack', title: i.title, impact: i.type === 'outage' ? 'major' : 'minor', url: i.url ?? 'https://slack-status.com', observed: true })),
  };
}

// Fastly has no API; fastly.mjs reads its status page. Notices (advisories, migrations) never count as problems.
async function fastly() {
  const f = await fastlyStatus();
  const open = f.incidents.filter((i) => !i.end);
  const bad = f.pops.filter((p) => p.level === 'minor' || p.level === 'major');
  const level = open.some((i) => i.impact === 'major') || bad.some((p) => p.level === 'major') ? 'major' : open.length || bad.length ? 'minor' : 'ok';
  return {
    service: { name: 'Fastly', level, url: FASTLY_URL,
      note: open[0]?.title ?? (bad.length ? `${bad.length} data centre${bad.length > 1 ? 's' : ''} degraded` : 'All services operational') },
    incidents: f.incidents.filter((i) => Date.parse(i.start) > since)
      .map(({ title, impact, start, end, endUnknown, url }) => ({ service: 'Fastly', title, impact, start, end, endUnknown, url })),
  };
}

// AWS Health only lists open events (resolved ones drop off), so like M365/Slack its history is our own log.
// The feed is UTF-16 JSON. status 3 = disruption, lower = degraded/informational. An event with no update
// for a week is a long-running regional problem (UAE + Bahrain since March 2026), not news: it is named
// in the note but doesn't turn the tile amber.
const AWS_URL = 'https://health.aws.amazon.com/health/status';
async function aws() {
  const buf = await curl('https://health.aws.amazon.com/public/currentevents');
  const text = buf[0] === 0xfe && buf[1] === 0xff ? buf.subarray(2).swap16().toString('utf16le')
    : buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
  const events = JSON.parse(text.trim() || '[]');
  const lastUpdate = (e) => Math.max(Number(e.date) || 0, ...(e.event_log ?? []).map((l) => Number(l.timestamp) || 0)) * 1000;
  const fresh = events.filter((e) => Date.now() - lastUpdate(e) < 7 * 864e5);
  const longRunning = events.filter((e) => !fresh.includes(e));
  const title = (e) => `${e.service_name}${e.region_name ? ` (${e.region_name})` : ''}: ${e.summary}`;
  return {
    service: { name: 'AWS', url: AWS_URL,
      level: fresh.some((e) => String(e.status) === '3') ? 'major' : fresh.length ? 'minor' : 'ok',
      note: fresh[0] ? title(fresh[0]) : longRunning.length
        ? `Operational, apart from long-running disruption in ${longRunning.map((e) => e.region_name).join(' and ')}` : 'All services operational' },
    active: fresh.map((e) => ({ service: 'AWS', title: title(e), impact: String(e.status) === '3' ? 'major' : 'minor', url: AWS_URL, observed: true })),
  };
}

let prev = {};
try { prev = JSON.parse(await readFile(FILE)); } catch {}
const now = new Date().toISOString();

const jobs = [microsoft(), aws(), ...STATUSPAGE.map(statuspage), fastly(), google(), slack()];
const names = ['Microsoft 365', 'AWS', ...STATUSPAGE.map(([n]) => n), 'Fastly', 'Google Cloud', 'Slack'];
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
