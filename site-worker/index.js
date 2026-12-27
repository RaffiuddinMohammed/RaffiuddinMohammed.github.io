// Serves the built site (_site) on qualitywright.com.
// Beyond static files it does two things:
//  1. sends www.qualitywright.com to the bare domain, so there is one canonical address;
//  2. adds security headers (GitHub Pages could not set these). Done here rather than in a
//     _headers file because _headers is skipped when a Worker runs first.
const SECURITY = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin',
  // Content-Security-Policy: only these places may supply code, styles, fonts and live data.
  // Images may come from any https host (headline thumbnails, favicons). If you add a new
  // script/widget/API host, add it here or the browser will block it.
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://s3.tradingview.com https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://news-relay.emailrafi.workers.dev https://outage-live.emailrafi.workers.dev https://cdn.jsdelivr.net https://cloudflareinsights.com https://api.open-meteo.com",
    "frame-src https://*.tradingview.com https://*.tradingview-widget.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' mailto:",
    "frame-ancestors 'self'",
    'upgrade-insecure-requests',
  ].join('; '),
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // http → https and www → apex in a single hop (also covered by the zone's
    // "Always Use HTTPS" setting, but this works even if that is switched off).
    if (url.protocol === 'http:' || url.hostname === 'www.qualitywright.com') {
      url.protocol = 'https:';
      url.hostname = 'qualitywright.com';
      return Response.redirect(url.toString(), 301);
    }
    // Google Search Console's HTML-file check must get a 200, but the assets layer
    // redirects /x.html → /x (307). Serve the verification file straight from its
    // pretty path instead. NEVER delete src/google*.html — verification is lost.
    const gsc = url.pathname.match(/^\/(google[0-9a-f]+)\.html$/);
    if (gsc) {
      const file = await env.ASSETS.fetch(new Request(new URL('/' + gsc[1], url), request));
      return new Response(file.body, {
        status: file.status,
        headers: { 'content-type': 'text/html; charset=utf-8', ...SECURITY },
      });
    }
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
    return out;
  },
};
