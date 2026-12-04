// Live Outage watch. Two jobs:
// 1. GET /  → the current level + note of every service, checked at most once a minute (outage-live.js on the
//    site polls this, so tiles and the outage pill update without a rebuild). Same rules as the build:
//    both use scripts/outage-sources.mjs.
// 2. Every 30 minutes (cron in wrangler.toml) → starts the "Outage watch" GitHub workflow (and Ruqayyah's site refresh), which keeps the
//    30-day incident log, charts and RSS. GitHub's own schedule skips most runs on small repos; a dispatch
//    from here doesn't get skipped. Needs the GITHUB_TOKEN secret (fine-grained, Actions: write, this repo only);
//    without it the cron does nothing.
// Deploy: cd worker/outage-live && npx wrangler deploy
import { sources } from '../../scripts/outage-sources.mjs';
import { fastlyFrom, FASTLY_URL, FASTLY_UA } from '../../scripts/fastly-core.mjs';

const TTL = 50e3; // under the page's 60s poll, so every poll gets a new check (60 here made it every other one)
const UA = 'Mozilla/5.0 (outage-watch; +https://raffiuddinmohammed.github.io/dashboards/outages/)';
const REPO = 'RaffiuddinMohammed/RaffiuddinMohammed.github.io';
const ALLOWED = [/^https:\/\/(www\.)?qualitywright\.com$/, /^https:\/\/raffiuddinmohammed\.github\.io$/, /^https?:\/\/localhost(:\d+)?$/];

const cors = (origin) => ({
  'access-control-allow-origin': ALLOWED.some((re) => re.test(origin)) ? origin : 'https://qualitywright.com',
  'vary': 'origin',
});

async function fetchOk(url, ua = UA) {
  const r = await fetch(url, { headers: { 'user-agent': ua, accept: '*/*' }, signal: AbortSignal.timeout(15e3) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return r;
}

const jobs = sources({
  getJSON: async (url) => (await fetchOk(url)).json(),
  getBytes: async (url) => new Uint8Array(await (await fetchOk(url)).arrayBuffer()),
  fastly: () => fastlyFrom(async (path) => (await fetchOk(FASTLY_URL + path, FASTLY_UA)).text(), { history: false }),
  since: 0,
  history: false, // the live view only needs "how is it right now"
});

// Kept per Worker instance: the latest good answer for each service, so one flaky status page shows its
// last known state (marked stale) instead of flipping the tile.
let cache = null;
const lastGood = new Map();

async function check() {
  const results = await Promise.allSettled(jobs.map(([, job]) => job()));
  const services = results.map((r, i) => {
    const name = jobs[i][0];
    if (r.status === 'fulfilled') {
      const { level, note } = r.value.service;
      const s = { name, level, note };
      lastGood.set(name, s);
      return s;
    }
    console.warn(`${name}: ${r.reason?.message}`);
    const old = lastGood.get(name);
    return old ? { ...old, stale: true } : { name, level: null, stale: true }; // null = the page keeps its built state
  });
  return { checked: new Date().toISOString(), services };
}

// A check over a minute old is redone inside the request that finds it, and that request waits for it (~1s;
// the page fetches in the background, so nobody sees the wait). Deliberately no refresh shared between
// requests: a background refresh started by one request didn't reliably replace the cache, so "checked"
// froze on a long-lived instance.
async function current() {
  if (cache && Date.now() - Date.parse(cache.checked) < TTL) return cache;
  cache = await check();
  return cache;
}

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors(origin), 'access-control-allow-methods': 'GET' } });
    if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    const data = await current();
    return new Response(JSON.stringify(data), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=30', ...cors(origin) },
    });
  },

  async scheduled(event, env) {
    // Each site's refresh workflow, started every 30 minutes. GitHub skips most scheduled runs on small repos;
    // a dispatch from here doesn't get skipped. Each needs its own token (fine-grained, that repo only, Actions: write).
    const jobs = [
      ['GITHUB_TOKEN', REPO, 'outages.yml'],                                      // Outage watch on this site
      ['RUQAYYAH_TOKEN', 'ruqayyah-uk/ruqayyah-uk.github.io', 'deploy.yml'],     // Ruqayyah: vacancies, events, news
    ];
    const results = await Promise.allSettled(jobs.map(async ([key, repo, wf]) => {
      if (!env[key]) return console.log(`${key} not set: skipping ${repo}`);
      const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${wf}/dispatches`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env[key]}`, accept: 'application/vnd.github+json', 'user-agent': 'outage-live-worker',
          'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
        body: JSON.stringify({ ref: 'main' }),
      });
      if (!r.ok) throw new Error(`${repo}: HTTP ${r.status} ${await r.text()}`);
    }));
    const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason.message);
    if (failed.length) throw new Error(`GitHub dispatch failed: ${failed.join(' | ')}`); // one failing never stops the other
  },
};
