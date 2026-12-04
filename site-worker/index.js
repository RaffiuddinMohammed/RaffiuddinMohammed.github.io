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
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.qualitywright.com') {
      url.hostname = 'qualitywright.com';
      return Response.redirect(url.toString(), 301);
    }
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
    return out;
  },
};
