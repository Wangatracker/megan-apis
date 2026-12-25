// /api/v2/tunzy/* — TUNZY Node-native MovieBox routes.
// Does not touch /api/v2/moviebox/* (python bridge stays intact).
// Uses h5-api.aoneroom.com (confirmed reachable from Altare via /api/debug/tunzy-test).

import type { Express, Request, Response } from 'express';

const API_HOST = 'h5-api.aoneroom.com';
const MOVIES_ORIGIN = 'https://netnaija.film';
const MOVIES_CLIENT_TOKEN = '1782669587,8e1d0d7e7f49451b0d5df14699a7e317';
const WEB_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36';

// Try all web BFF domains — each returns slightly different streams
const WEB_DOMAINS = [
  'https://netnaija.film',
  'https://123moviesfree.club',
  'https://movie-box.co',
  'https://movieboxonline.net',
  'https://sflix.film',
  'https://movieboxhd.net',
];

let tokenCache: { value: string; expiry: number } | null = null;

async function getToken(): Promise<string> {
  const now = Date.now();
  if (tokenCache && now < tokenCache.expiry) return tokenCache.value;

  const res = await fetch(`https://${API_HOST}/wefeed-h5api-bff/home`, {
    headers: {
      'Host': API_HOST,
      'Accept': 'application/json',
      'User-Agent': WEB_UA,
      'Origin': MOVIES_ORIGIN,
      'Referer': `${MOVIES_ORIGIN}/`,
      'x-client-info': '{"timezone":"Africa/Lagos"}',
      'x-client-token': MOVIES_CLIENT_TOKEN,
      'x-request-lang': 'en',
      'save-data': 'on',
    },
    signal: AbortSignal.timeout(15000),
  });

  const xUser = res.headers.get('x-user');
  if (!xUser) throw new Error(`Token fetch failed: HTTP ${res.status}`);
  const token = JSON.parse(xUser).token;
  tokenCache = { value: token, expiry: now + 77 * 24 * 60 * 60 * 1000 };
  return token;
}

async function searchMovieBox(keyword: string, page = 1, perPage = 20) {
  const token = await getToken();
  const res = await fetch(`https://${API_HOST}/wefeed-h5api-bff/subject/search`, {
    method: 'POST',
    headers: {
      'Host': API_HOST,
      'Accept': 'application/json',
      'Authorization': `Bearer ${token}`,
      'User-Agent': WEB_UA,
      'Origin': MOVIES_ORIGIN,
      'Referer': `${MOVIES_ORIGIN}/`,
      'Content-Type': 'application/json',
      'x-client-info': '{"timezone":"Africa/Lagos"}',
      'x-request-lang': 'en',
      'save-data': 'on',
    },
    body: JSON.stringify({ keyword, page, perPage, subjectType: 0 }),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json();
  return json?.data?.items || [];
}

// Resolves detailPath from subjectId — needed because /stream wants detailPath
async function resolveDetailPath(subjectId: string): Promise<string | null> {
  // Try the detail endpoint directly with subjectId
  try {
    const token = await getToken();
    const res = await fetch(
      `https://${API_HOST}/wefeed-h5api-bff/subject/get?subjectId=${subjectId}`,
      {
        headers: {
          'Host': API_HOST,
          'Accept': 'application/json',
          'Authorization': `Bearer ${token}`,
          'User-Agent': WEB_UA,
          'Origin': MOVIES_ORIGIN,
          'Referer': `${MOVIES_ORIGIN}/`,
          'x-client-info': '{"timezone":"Africa/Lagos"}',
          'x-request-lang': 'en',
          'save-data': 'on',
        },
        signal: AbortSignal.timeout(12000),
      },
    );
    if (res.status === 200) {
      const json = await res.json();
      const detailUrl = json?.data?.detailUrl || '';
      const dp = detailUrl.split('/').filter(Boolean).pop();
      if (dp) return dp;
    }
  } catch {}
  return null;
}

async function getStreams(subjectId: string, detailPath: string, se = 0, ep = 0) {
  const token = await getToken();
  const streams: any[] = [];
  const seen = new Set<string>();

  for (const domain of WEB_DOMAINS) {
    try {
      const host = new URL(domain).host;
      const qs = `subjectId=${subjectId}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1`;
      const res = await fetch(`${domain}/wefeed-h5api-bff/subject/play?${qs}`, {
        headers: {
          'Host': host,
          'User-Agent': 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36',
          'Referer': `${domain}/movies/${detailPath}?id=${subjectId}&type=/movie/detail&detailSe=${se}&detailEp=${ep}&lang=en`,
          'Accept': 'application/json',
          'x-client-info': '{"timezone":"Asia/Calcutta"}',
          'x-request-lang': 'en',
          'x-vip-restrict': '0',
          'x-no-high-risk-restrict': '0',
          'x-source': 'moviebox',
          'Authorization': `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(12000),
      });
      if (res.status !== 200) continue;
      const json = await res.json();
      if (json.code !== 0) continue;

      for (const s of json.data?.streams || []) {
        if (!s.url || seen.has(s.url)) continue;
        seen.add(s.url);
        streams.push({
          quality: String(s.resolutions || s.quality || 'unknown'),
          quality_value: parseInt(String(s.resolutions || '0'), 10) || 0,
          format: s.format || 'MP4',
          size_mb: s.size ? Number((Number(s.size) / 1048576).toFixed(1)) : 0,
          codec: s.codecName || null,
          duration_sec: s.duration || null,
          url: s.url,
          source: domain,
        });
      }

      for (const d of json.data?.dash || []) {
        if (!d.url || seen.has(d.url)) continue;
        seen.add(d.url);
        streams.push({
          quality: '1080p (Adaptive)',
          quality_value: 1080,
          format: 'DASH',
          size_mb: 0,
          codec: 'hevc/h264',
          duration_sec: null,
          url: d.url,
          source: domain,
          cookie: d.signCookie || null,
        });
      }

      if (streams.length >= 3) break; // got enough — stop early
    } catch {
      continue;
    }
  }

  streams.sort((a, b) => b.quality_value - a.quality_value);
  return streams;
}

function publicBase(): string {
  const host = process.env.PUBLIC_API_HOST || 'megan-apis.go.altare.global';
  return `https://${host}`;
}

export function registerTunzyRoutes(app: Express): void {
  // ─── SEARCH ──────────────────────────────────────────────────────────
  app.get('/api/v2/tunzy/search', async (req: Request, res: Response) => {
    const q = req.query.q as string;
    const page = parseInt(req.query.page as string) || 1;
    if (!q) return res.status(400).json({ status: false, error: "Parameter 'q' required" });

    try {
      const items = await searchMovieBox(q, page);
      return res.json({
        status: true,
        provider: 'TUNZY',
        query: q,
        page,
        count: items.length,
        results: items.map((it: any) => ({
          subjectId: it.subjectId,
          title: it.title,
          year: it.releaseDate?.slice(0, 4),
          type: it.subjectType === 2 ? 'series' : 'movie',
          rating: it.imdbRatingValue,
          country: it.countryName,
          genre: it.genre,
          cover: it.cover?.url || null,
          detailPath: it.detailPath,
        })),
      });
    } catch (e: any) {
      return res.status(502).json({ status: false, error: e.message });
    }
  });

  // ─── STREAM (main endpoint) ──────────────────────────────────────────
  app.get('/api/v2/tunzy/stream', async (req: Request, res: Response) => {
    const subjectId = req.query.subjectId as string;
    let detailPath = req.query.detailPath as string | undefined;
    const se = parseInt(req.query.se as string) || 0;
    const ep = parseInt(req.query.ep as string) || 0;

    if (!subjectId) return res.status(400).json({ status: false, error: "Parameter 'subjectId' required" });

    try {
      // Auto-resolve detailPath if missing
      if (!detailPath) {
        detailPath = (await resolveDetailPath(subjectId)) || undefined;
        if (!detailPath) {
          return res.status(404).json({
            status: false,
            error: 'Could not resolve detailPath for this subjectId',
            hint: 'Pass ?detailPath= directly from /search results',
          });
        }
      }

      const streams = await getStreams(subjectId, detailPath, se, ep);
      const base = publicBase();

      const withProxy = streams.map((s) => {
        const qs = new URLSearchParams({ url: s.url });
        qs.set('referer', `${s.source}/`);
        qs.set('origin', s.source);
        return {
          ...s,
          proxy_url: `${base}/api/v2/tunzy/proxy?${qs.toString()}`,
        };
      });

      return res.json({
        status: true,
        provider: 'TUNZY',
        subjectId,
        detailPath,
        season: se,
        episode: ep,
        count: withProxy.length,
        streams: withProxy,
      });
    } catch (e: any) {
      return res.status(502).json({ status: false, error: e.message });
    }
  });

  // ─── PROXY (CDN streaming) ───────────────────────────────────────────
  app.get('/api/v2/tunzy/proxy', async (req: Request, res: Response) => {
    const url = req.query.url as string;
    if (!url || !/^https?:\/\//i.test(url)) {
      return res.status(400).json({ status: false, error: 'Parameter ?url= required (https)' });
    }

    const referer = (req.query.referer as string) || 'https://moviebox01.com/';
    const origin = (req.query.origin as string) || referer.replace(/\/$/, '');

    try {
      const upstream = await fetch(url, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36',
          'Referer': referer,
          'Origin': origin,
          'Accept': '*/*',
          ...(req.headers.range ? { Range: req.headers.range } : {}),
        },
      });

      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
      const cl = upstream.headers.get('content-length');
      if (cl) res.setHeader('Content-Length', cl);
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      if (upstream.headers.get('accept-ranges')) {
        res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges')!);
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Range');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      res.status(upstream.status);

      if (req.method === 'HEAD' || !upstream.body) return res.end();

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (e: any) {
      if (!res.headersSent) {
        res.status(502).json({ status: false, error: e.message });
      }
    }
  });

  // ─── HEALTH ──────────────────────────────────────────────────────────
  app.get('/api/v2/tunzy/health', async (_req: Request, res: Response) => {
    try {
      const token = await getToken();
      return res.json({
        status: true,
        provider: 'TUNZY',
        token_ok: !!token,
        token_preview: token.slice(0, 40),
        api_host: API_HOST,
        domains: WEB_DOMAINS,
      });
    } catch (e: any) {
      return res.json({ status: false, error: e.message });
    }
  });


  // ─── DEBUG: test each web domain individually ─────────────────────────
  app.get('/api/v2/tunzy/debug-domains', async (req: Request, res: Response) => {
    const subjectId = (req.query.subjectId as string) || '8906247916759695608';
    const detailPath = (req.query.detailPath as string) || 'avatar-WLDIi21IUBa';
    const token = await getToken();
    const results: any[] = [];

    for (const domain of WEB_DOMAINS) {
      const host = new URL(domain).host;
      const t0 = Date.now();
      try {
        const qs = `subjectId=${subjectId}&se=0&ep=0&detailPath=${encodeURIComponent(detailPath)}&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1`;
        const res2 = await fetch(`${domain}/wefeed-h5api-bff/subject/play?${qs}`, {
          headers: {
            'Host': host,
            'Accept': 'application/json',
            'Authorization': `Bearer ${token}`,
            'User-Agent': WEB_UA,
            'Origin': domain,
            'Referer': `${domain}/videoPlayPage/${detailPath}`,
            'x-client-info': '{"timezone":"Africa/Lagos"}',
            'x-request-lang': 'en',
            'save-data': 'on',
          },
          signal: AbortSignal.timeout(10000),
        });
        const elapsed = Date.now() - t0;
        let json: any = null;
        try { json = await res2.json(); } catch {}
        results.push({
          domain,
          status: res2.status,
          elapsed_ms: elapsed,
          code: json?.code,
          streams: json?.data?.streams?.length || 0,
          dash: json?.data?.dash?.length || 0,
          first_quality: json?.data?.streams?.[0]?.resolutions || null,
          error: !res2.ok ? `HTTP ${res2.status}` : null,
        });
      } catch (e: any) {
        results.push({
          domain,
          status: 0,
          elapsed_ms: Date.now() - t0,
          error: e.message,
          cause: e.cause?.code || null,
        });
      }
    }
    return res.json({ results });
  });

  console.log('✅ TUNZY Routes Registered (Node-native MovieBox):');
  console.log('  GET /api/v2/tunzy/health');
  console.log('  GET /api/v2/tunzy/search?q=');
  console.log('  GET /api/v2/tunzy/stream?subjectId=&detailPath=');
  console.log('  GET /api/v2/tunzy/proxy?url=');
}
