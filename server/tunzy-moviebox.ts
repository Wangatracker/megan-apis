// TUNZY-style MovieBox scraper — pure Node, no Python bridge.
// Uses h5-api.aoneroom.com (works from Altare per /api/debug/tunzy-test).
// Loops multiple web BFF domains for full quality tiers (1080p/720p/480p/360p).

const API_HOST = 'h5-api.aoneroom.com';
const MOVIES_ORIGIN = 'https://netnaija.film';
const MOVIES_CLIENT_TOKEN = '1782669587,8e1d0d7e7f49451b0d5df14699a7e317';
const WEB_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36';

const WEB_DOMAINS = [
  'https://netnaija.film',
  'https://123moviesfree.club',
  'https://movie-box.co',
  'https://movieboxonline.net',
  'https://sflix.film',
  'https://movieboxhd.net',
  'https://h5-api.aoneroom.com',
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
  if (!xUser) throw new Error(`Token failed: HTTP ${res.status}`);
  const token = JSON.parse(xUser).token;
  tokenCache = { value: token, expiry: now + 77 * 24 * 60 * 60 * 1000 };
  return token;
}

export async function searchTunzy(keyword: string, page = 1, perPage = 20) {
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
  return json.data?.items || [];
}

export async function getDetailTunzy(detailPath: string) {
  const token = await getToken();
  const res = await fetch(
    `https://${API_HOST}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`,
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
      signal: AbortSignal.timeout(15000),
    },
  );
  return res.json();
}

// The key function — loops all web domains to get ALL quality streams
export async function getSourcesTunzy(
  subjectId: string,
  detailPath: string,
  se = 0,
  ep = 0,
) {
  const token = await getToken();
  const streams: any[] = [];
  const seen = new Set<string>();

  // Try each web BFF domain for full quality MP4s
  for (const domain of WEB_DOMAINS) {
    try {
      const host = new URL(domain).host;
      const url = `${domain}/wefeed-h5api-bff/subject/play?subjectId=${subjectId}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1`;
      const res = await fetch(url, {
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
        signal: AbortSignal.timeout(12000),
      });
      if (res.status !== 200) continue;
      const json = await res.json();
      if (json.code !== 0) continue;

      const rawStreams = json.data?.streams || [];
      const dashItems = json.data?.dash || [];

      for (const s of rawStreams) {
        const u = s.url;
        if (!u || seen.has(u)) continue;
        seen.add(u);
        streams.push({
          quality: String(s.resolutions || s.quality || 'unknown'),
          quality_value: parseInt(String(s.resolutions || '0'), 10) || 0,
          format: s.format || 'MP4',
          size_mb: s.size ? Number((Number(s.size) / 1048576).toFixed(1)) : 0,
          codec: s.codecName || null,
          duration_sec: s.duration || null,
          url: u,
          source: domain,
          required_headers: {
            'User-Agent': 'Mozilla/5.0',
            'Referer': `${domain}/`,
            'Origin': domain,
          },
        });
      }

      for (const d of dashItems) {
        const u = d.url;
        if (!u || seen.has(u)) continue;
        seen.add(u);
        streams.push({
          quality: '1080p (Adaptive)',
          quality_value: 1080,
          format: 'DASH',
          size_mb: 0,
          codec: 'hevc/h264',
          duration_sec: null,
          url: u,
          source: domain,
          cookie: d.signCookie || null,
          required_headers: {
            'User-Agent': 'Mozilla/5.0',
            'Referer': `${domain}/`,
            'Origin': domain,
          },
        });
      }

      if (streams.length > 0) break; // got streams — stop looping
    } catch {
      continue;
    }
  }

  streams.sort((a, b) => b.quality_value - a.quality_value);
  return streams;
}
