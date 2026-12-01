// State of the internet: where the big networks are healthy or struggling right now, plotted on a world map.
// Sources (all public, no account): Cloudflare's status page (~345 data centres by city, plus its incident log
// for history), Fastly's status page (~160 data centres, read as HTML by fastly.mjs), the AWS Health Dashboard
// (open events per region) and Akamai's status page (products, no locations).
// Runs with Outage watch in outages.yml. Writes src/_data/netmap.json and prints "changed" or "unchanged".
import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fastly } from './fastly.mjs';

const run = promisify(execFile);
const FILE = new URL('../src/_data/netmap.json', import.meta.url);
const KEEP_DAYS = 90; // history kept for the reliability ranking
const since = Date.now() - KEEP_DAYS * 864e5;

async function get(url) {
  const { stdout } = await run('curl', ['-sSfL', '--max-time', '30', '--retry', '2', '-A', 'Mozilla/5.0 (state-of-the-internet)', url],
    { maxBuffer: 20 * 1024 * 1024, encoding: 'buffer' });
  // AWS serves UTF-16 (big-endian, with a byte-order mark); everyone else UTF-8. TextDecoder drops the BOM.
  const bom = stdout[0] === 0xfe && stdout[1] === 0xff ? 'utf-16be' : stdout[0] === 0xff && stdout[1] === 0xfe ? 'utf-16le' : 'utf-8';
  const text = new TextDecoder(bom).decode(stdout);
  return JSON.parse(text);
}

// IATA airport code -> [lat, lon, country], built from OurAirports (public domain). Cloudflare names its data centres by airport code.
const IATA = JSON.parse(await readFile(new URL('./data/iata.json', import.meta.url)));
// Codes Cloudflare uses that aren't (or are no longer) live airports
Object.assign(IATA, {
  QWJ: [-22.74, -47.33, 'BR'], TXL: [52.52, 13.4, 'DE'], KIV: [47.01, 28.86, 'MD'],
  JXG: [30.75, 120.76, 'CN'], FRU: [42.87, 74.59, 'KG'],
});

// Cloudflare's status words, folded into the four levels the site uses everywhere.
// "partial_outage" is shown as "Re-routed" on their page: traffic moved to a nearby city, most visitors notice nothing.
const CF_LEVEL = { operational: 'ok', under_maintenance: 'maint', degraded_performance: 'minor', partial_outage: 'minor', major_outage: 'major' };
const CF_WORD = { operational: 'Operational', under_maintenance: 'Maintenance', degraded_performance: 'Degraded', partial_outage: 'Re-routed', major_outage: 'Outage' };

async function cloudflare() {
  const host = 'https://www.cloudflarestatus.com';
  const [{ components }, { incidents }] = await Promise.all([get(`${host}/api/v2/components.json`), get(`${host}/api/v2/incidents.json`)]);
  const groups = Object.fromEntries(components.filter((c) => c.group).map((c) => [c.id, c.name]));
  const pops = [], unmapped = [];
  for (const c of components) {
    const m = !c.group && c.name.match(/^(.*?)\s*-\s*\(([A-Z]{3})\)\s*$/);
    if (!m) continue;
    const [, place, code] = m;
    const geo = IATA[code];
    if (!geo) { unmapped.push(c.name); continue; }
    pops.push({ code, name: place.replace(/[“”"]/g, '').replace(/\s+,/, ','), region: groups[c.group_id] ?? 'Other',
      lat: geo[0], lon: geo[1], level: CF_LEVEL[c.status] ?? 'minor', word: CF_WORD[c.status] ?? c.status });
  }
  // History: incidents Cloudflare tied to a city. Their feed only holds the last 50, so we keep our own copy.
  const byName = Object.fromEntries(pops.map((p) => [`${p.name} - (${p.code})`, p.code]));
  const cityCode = (n) => n.match(/\(([A-Z]{3})\)\s*$/)?.[1];
  const history = incidents.filter((i) => i.impact !== 'none').flatMap((i) => {
    const codes = [...new Set((i.components ?? []).map((c) => byName[c.name] ?? cityCode(c.name)).filter(Boolean))];
    return codes.length ? [{ id: i.id, provider: 'Cloudflare', codes, title: i.name, impact: i.impact === 'critical' ? 'major' : i.impact,
      start: i.started_at ?? i.created_at, end: i.resolved_at ?? null, url: i.shortlink ?? host }] : [];
  });
  return { pops, unmapped, history };
}

// AWS regions and roughly where they are. The status feed names regions inside each event's ARN.
const AWS_REGIONS = {
  'us-east-1': ['N. Virginia', 38.9, -77.4], 'us-east-2': ['Ohio', 40.0, -83.0], 'us-west-1': ['N. California', 37.4, -121.9],
  'us-west-2': ['Oregon', 45.8, -119.7], 'ca-central-1': ['Montreal', 45.5, -73.6], 'ca-west-1': ['Calgary', 51.0, -114.1],
  'mx-central-1': ['Mexico', 20.6, -100.4], 'sa-east-1': ['São Paulo', -23.5, -46.6], 'eu-west-1': ['Ireland', 53.3, -6.3],
  'eu-west-2': ['London', 51.5, -0.1], 'eu-west-3': ['Paris', 48.9, 2.35], 'eu-central-1': ['Frankfurt', 50.1, 8.7],
  'eu-central-2': ['Zurich', 47.4, 8.5], 'eu-north-1': ['Stockholm', 59.3, 18.1], 'eu-south-1': ['Milan', 45.5, 9.2],
  'eu-south-2': ['Spain', 41.6, -0.9], 'me-south-1': ['Bahrain', 26.1, 50.6], 'me-central-1': ['UAE', 24.5, 54.4],
  'il-central-1': ['Tel Aviv', 32.1, 34.8], 'af-south-1': ['Cape Town', -33.9, 18.4], 'ap-east-1': ['Hong Kong', 22.3, 114.2],
  'ap-east-2': ['Taipei', 25.0, 121.5], 'ap-south-1': ['Mumbai', 19.1, 72.9], 'ap-south-2': ['Hyderabad', 17.4, 78.5],
  'ap-southeast-1': ['Singapore', 1.35, 103.8], 'ap-southeast-2': ['Sydney', -33.9, 151.2], 'ap-southeast-3': ['Jakarta', -6.2, 106.8],
  'ap-southeast-4': ['Melbourne', -37.8, 145.0], 'ap-southeast-5': ['Malaysia', 3.1, 101.7], 'ap-southeast-6': ['New Zealand', -36.85, 174.76],
  'ap-southeast-7': ['Thailand', 13.75, 100.5], 'ap-northeast-1': ['Tokyo', 35.7, 139.7], 'ap-northeast-2': ['Seoul', 37.6, 127.0],
  'ap-northeast-3': ['Osaka', 34.7, 135.5],
};
// AWS Health status codes: 1 informational, 2 degraded, 3 disruption (0 = resolved)
const AWS_LEVEL = { 1: 'minor', 2: 'minor', 3: 'major' };
const AWS_WORD = { 1: 'Informational', 2: 'Degraded', 3: 'Disruption' };

async function aws() {
  const events = await get('https://health.aws.amazon.com/public/currentevents');
  const open = (Array.isArray(events) ? events : []).filter((e) => AWS_LEVEL[e.status]);
  const rank = { ok: 0, minor: 1, major: 2 };
  const regions = Object.entries(AWS_REGIONS).map(([code, [name, lat, lon]]) => ({ code, name, lat, lon, level: 'ok', word: 'Operational', events: [] }));
  const history = [];
  for (const e of open) {
    const code = e.arn?.split(':')[3] || e.service?.match(/[a-z]{2}-[a-z]+-\d$/)?.[0];
    const r = regions.find((x) => x.code === code);
    const lvl = AWS_LEVEL[e.status];
    const n = Object.keys(e.impacted_services ?? {}).length;
    const title = `${e.service_name}: ${e.summary}${n > 1 ? ` (${n} services)` : ''}`;
    if (r) {
      r.events.push(title);
      if (rank[lvl] > rank[r.level]) { r.level = lvl; r.word = AWS_WORD[e.status]; }
    }
    history.push({ id: e.arn, provider: 'AWS', codes: [code ?? 'global'], title: `${r?.name ?? e.region_name ?? 'Global'}: ${title}`,
      impact: lvl, start: new Date(Number(e.date) * 1000).toISOString(), end: null, url: 'https://health.aws.amazon.com/health/status' });
  }
  return { regions, history };
}

// Fastly names some data centres by city or metro code rather than an airport (most of India, plus LON, NYC, PAR...)
const FASTLY_PLACES = {
  Chicago: [41.88, -87.63], 'New York': [40.71, -74.01], London: [51.51, -0.13], Paris: [48.86, 2.35], Tokyo: [35.68, 139.69],
  Agra: [27.18, 78.01], Ahmedabad: [23.02, 72.57], Ambala: [30.38, 76.78], Asansol: [23.68, 86.98], Bangalore: [12.97, 77.59],
  Berhampur: [19.31, 84.79], Bhopal: [23.26, 77.41], Bhubaneshwar: [20.3, 85.82], Chandigarh: [30.73, 76.78], Chennai: [13.08, 80.27],
  Delhi: [28.61, 77.21], Dhanbad: [23.8, 86.43], Guwahati: [26.14, 91.74], Howrah: [22.59, 88.31], Hyderabad: [17.39, 78.49],
  Jaipur: [26.91, 75.79], Kochi: [9.93, 76.27], Kolkata: [22.57, 88.36], Lucknow: [26.85, 80.95], Ludhiana: [30.9, 75.86],
  Meerut: [28.98, 77.71], Mumbai: [19.08, 72.88], Noida: [28.54, 77.39], Patna: [25.59, 85.14], Sambalpur: [21.47, 83.97],
  Shimla: [31.1, 77.17], 'Srinagar-Nahota': [34.08, 74.8], Vijaywada: [16.51, 80.65], Warrangal: [17.97, 79.59],
};

async function fastlyMap() {
  const f = await fastly();
  const pops = [], unmapped = [];
  for (const p of f.pops) {
    if (p.region === 'Other') continue; // product rows like "Content Delivery (CDN)", not places
    const geo = FASTLY_PLACES[p.name] ?? IATA[p.code];
    if (!geo) { unmapped.push(`Fastly ${p.name} (${p.code})`); continue; }
    pops.push({ ...p, lat: geo[0], lon: geo[1] });
  }
  return { pops, unmapped, history: f.incidents, notices: f.notices };
}

async function akamai() {
  const s = await get('https://www.akamaistatus.com/api/v2/summary.json');
  const LEVEL = { none: 'ok', minor: 'minor', major: 'major', critical: 'major', maintenance: 'ok' };
  return {
    level: LEVEL[s.status.indicator] ?? 'minor', note: s.status.description, url: 'https://www.akamaistatus.com',
    total: s.components.filter((c) => !c.group).length,
    issues: s.components.filter((c) => !c.group && c.status !== 'operational').map((c) => ({ name: c.name, level: CF_LEVEL[c.status] ?? 'minor', word: CF_WORD[c.status] ?? c.status })),
  };
}

let prev = {};
try { prev = JSON.parse(await readFile(FILE)); } catch {}
const now = new Date().toISOString();
const [cf, aw, ak, fa] = await Promise.allSettled([cloudflare(), aws(), akamai(), fastlyMap()]);
const keep = (r, name, fallback) => {
  if (r.status === 'fulfilled') { console.log(`✓ ${name}`); return r.value; }
  console.warn(`✗ ${name}: ${r.reason.message.split('\n')[0]} — keeping previous`);
  return fallback ? { ...fallback, stale: true } : null;
};
const cfv = keep(cf, 'Cloudflare', prev.cloudflare && { pops: prev.cloudflare, history: [] });
const awv = keep(aw, 'AWS', prev.aws && { regions: prev.aws, history: [] });
const akv = keep(ak, 'Akamai', prev.akamai);
const fav = keep(fa, 'Fastly', prev.fastly && { pops: prev.fastly, history: [], notices: prev.fastlyNotices ?? [] });

// Merge fresh incidents into the saved log (newer copy wins), drop anything older than KEEP_DAYS.
// An AWS event that disappears from the open list has ended: close it the first time we notice.
const fresh = [...(cfv?.history ?? []), ...(awv?.history ?? []), ...(fav?.history ?? [])];
const freshIds = new Set(fresh.map((h) => h.id));
const awsOk = aw.status === 'fulfilled';
const history = [...fresh, ...(prev.history ?? []).filter((h) => !freshIds.has(h.id))
  .map((h) => (h.provider === 'AWS' && !h.end && awsOk ? { ...h, end: now, endObserved: true } : h))]
  .filter((h) => Date.parse(h.end ?? now) > since)
  .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));

const out = { cloudflare: cfv?.pops ?? [], cloudflareStale: !!cfv?.stale,
  unmapped: [...(cfv?.unmapped ?? []), ...(fav?.unmapped ?? [])],
  aws: awv?.regions ?? [], awsStale: !!awv?.stale, akamai: akv,
  fastly: fav?.pops ?? [], fastlyStale: !!fav?.stale, fastlyNotices: fav?.notices ?? [], history };
const strip = (o) => JSON.stringify({ ...o, checked: undefined });
const changed = strip(out) !== strip(prev);
await writeFile(FILE, JSON.stringify({ checked: now, ...out }, null, 1));
const bad = out.cloudflare.filter((p) => p.level !== 'ok').length;
console.log(`${out.cloudflare.length} Cloudflare cities (${bad} not OK), ${out.fastly.length} Fastly (${out.fastly.filter((p) => p.level !== 'ok').length} not OK), ${out.aws.filter((r) => r.level !== 'ok').length} AWS regions with events, ${history.length} incidents in history`);
if (out.unmapped.length) console.warn(`No coordinates for: ${out.unmapped.join('; ')} — add them to the overrides above`);
console.log(changed ? 'changed' : 'unchanged');
