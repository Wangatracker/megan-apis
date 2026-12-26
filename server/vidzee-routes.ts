// VidZee movie streaming + download API.
// Uses VidZee's HLS streams, remuxed to fragmented MP4 via ffmpeg.
// Also includes TMDB search for finding movies by title.

import type { Express, Request, Response } from 'express';
import { spawn } from 'child_process';

// Try ffmpeg-static first, fall back to system ffmpeg
let FFMPEG_PATH: string;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  FFMPEG_PATH = require('ffmpeg-static') || 'ffmpeg';
} catch {
  FFMPEG_PATH = 'ffmpeg';
}

const TMDB_API_KEY = process.env.TMDB_API_KEY || '68e094699525b18a70bab2f86b1fa706';
const VIDZEE_API = 'https://core.vidzee.wtf';
const VIDZEE_REFERER = 'https://player.vidzee.wtf/';
const VIDZEE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const VIDZEE_SERVERS = ['dcloud', 'tik', 'ipcloud', 'v6:Hindi'];

interface VidzeeSource {
  url: string;
  server: string;
  language: string;
}

async function getVidzeeStreamUrl(
  tmdbId: string,
  type: string,
  season: number,
  episode: number,
): Promise<VidzeeSource | null> {
  for (const server of VIDZEE_SERVERS) {
    try {
      const path = type === 'tv'
        ? `/streams/tv/${tmdbId}/${season}/${episode}`
        : `/streams/movie/${tmdbId}`;
      const res = await fetch(`${VIDZEE_API}${path}?s=${encodeURIComponent(server)}&e=0`, {
        headers: { 'User-Agent': VIDZEE_UA, 'Referer': VIDZEE_REFERER },
        signal: AbortSignal.timeout(12000),
      });
      const json: any = await res.json().catch(() => ({}));
      if (json.url && /^https?:\/\//.test(json.url)) {
        return { url: json.url, server, language: json.language || 'unknown' };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function streamRemux(
  res: Response,
  url: string,
  opts: { download?: boolean; filename?: string } = {},
) {
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-user_agent', VIDZEE_UA,
    '-referer', VIDZEE_REFERER,
    '-i', url,
    '-c', 'copy',
    '-bsf:a', 'aac_adtstoasc',
    '-f', 'mp4',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    'pipe:1',
  ];

  const ff = spawn(FFMPEG_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });

  let started = false;
  let stderr = '';
  ff.stderr.on('data', (d) => { stderr += d.toString(); });

  ff.stdout.once('data', (chunk) => {
    started = true;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (opts.download && opts.filename) {
      res.setHeader('Content-Disposition', `attachment; filename="${opts.filename}"`);
    }
    res.write(chunk);
    ff.stdout.pipe(res);
  });

  ff.on('error', (e) => {
    if (!res.headersSent) {
      res.status(502).json({ status: false, error: `ffmpeg spawn failed: ${e.message}` });
    }
  });

  ff.on('close', (code) => {
    if (!started) {
      if (!res.headersSent) {
        res.status(502).json({ status: false, error: 'remux failed', detail: stderr.slice(-400).trim() });
      }
    } else if (!res.writableEnded) {
      res.end();
    }
    if (code) console.warn(`[vidzee] ffmpeg exit code=${code} ${stderr.slice(-200).trim()}`);
  });

  res.on('close', () => {
    if (ff.exitCode === null && !ff.killed) ff.kill('SIGKILL');
  });
}

export function registerVidzeeRoutes(app: Express): void {
  // ═══ SEARCH (TMDB lookup) ═══
  app.get('/api/v2/movies/search', async (req: Request, res: Response) => {
    const q = req.query.q as string;
    const type = (req.query.type as string) || 'multi';
    if (!q) return res.status(400).json({ status: false, error: 'Parameter q required' });

    try {
      const searchType = type === 'movie' ? 'movie' : type === 'tv' ? 'tv' : 'multi';
      const r = await fetch(
        `https://api.themoviedb.org/3/search/${searchType}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(q)}&language=en-US`,
        { signal: AbortSignal.timeout(10000) },
      );
      const json: any = await r.json();
      const results = (json.results || [])
        .filter((x: any) => !x.media_type || x.media_type === 'movie' || x.media_type === 'tv')
        .slice(0, 20)
        .map((x: any) => ({
          tmdb_id: x.id,
          type: x.media_type || searchType,
          title: x.title || x.name,
          year: (x.release_date || x.first_air_date || '').slice(0, 4),
          overview: x.overview?.slice(0, 200),
          poster: x.poster_path ? `https://image.tmdb.org/t/p/w500${x.poster_path}` : null,
          rating: x.vote_average,
        }));
      return res.json({ status: true, query: q, count: results.length, results });
    } catch (e: any) {
      return res.status(502).json({ status: false, error: e.message });
    }
  });

  // ═══ SOURCES (list available servers) ═══
  app.get('/api/v2/movies/vidzee/sources/:tmdbId', async (req: Request, res: Response) => {
    const tmdbId = req.params.tmdbId;
    const type = (req.query.type as string) || 'movie';
    const season = parseInt(req.query.season as string) || 0;
    const episode = parseInt(req.query.episode as string) || 0;

    const results: any[] = [];
    for (const server of VIDZEE_SERVERS) {
      try {
        const path = type === 'tv'
          ? `/streams/tv/${tmdbId}/${season}/${episode}`
          : `/streams/movie/${tmdbId}`;
        const r = await fetch(`${VIDZEE_API}${path}?s=${encodeURIComponent(server)}&e=0`, {
          headers: { 'User-Agent': VIDZEE_UA, 'Referer': VIDZEE_REFERER },
          signal: AbortSignal.timeout(12000),
        });
        const json: any = await r.json().catch(() => ({}));
        results.push({
          server,
          available: !!(json.url && /^https?:\/\//.test(json.url)),
          language: json.language || null,
          stream_url_preview: json.url?.slice(0, 80) || null,
        });
      } catch (e: any) {
        results.push({ server, available: false, error: e.message });
      }
    }
    return res.json({
      status: true,
      provider: 'VidZee',
      tmdbId,
      type,
      servers: results,
    });
  });

  // ═══ STREAM (browser playback) ═══
  app.get('/api/v2/movies/vidzee/stream/:tmdbId', async (req: Request, res: Response) => {
    const tmdbId = req.params.tmdbId;
    const type = (req.query.type as string) || 'movie';
    const season = parseInt(req.query.season as string) || 0;
    const episode = parseInt(req.query.episode as string) || 0;
    try {
      const source = await getVidzeeStreamUrl(tmdbId, type, season, episode);
      if (!source) return res.status(404).json({ status: false, error: 'No VidZee source available' });
      console.log(`[vidzee] streaming ${tmdbId} via ${source.server} (${source.language})`);
      return streamRemux(res, source.url, { download: false });
    } catch (e: any) {
      if (!res.headersSent) res.status(502).json({ status: false, error: e.message });
    }
  });

  // ═══ DOWNLOAD (attachment) ═══
  app.get('/api/v2/movies/vidzee/download/:tmdbId', async (req: Request, res: Response) => {
    const tmdbId = req.params.tmdbId;
    const type = (req.query.type as string) || 'movie';
    const season = parseInt(req.query.season as string) || 0;
    const episode = parseInt(req.query.episode as string) || 0;
    const filename = (req.query.filename as string) || `movie-${tmdbId}.mp4`;
    try {
      const source = await getVidzeeStreamUrl(tmdbId, type, season, episode);
      if (!source) return res.status(404).json({ status: false, error: 'No VidZee source available' });
      console.log(`[vidzee] downloading ${tmdbId} via ${source.server} (${source.language})`);
      return streamRemux(res, source.url, { download: true, filename });
    } catch (e: any) {
      if (!res.headersSent) res.status(502).json({ status: false, error: e.message });
    }
  });

  // ═══ UNIFIED: /api/v2/movies/stream?tmdbId=19995 ═══
  // Auto-detects if it's a movie or TV based on ?type=
  app.get('/api/v2/movies/stream', async (req: Request, res: Response) => {
    const tmdbId = req.query.tmdbId as string;
    const type = (req.query.type as string) || 'movie';
    const season = parseInt(req.query.season as string) || 0;
    const episode = parseInt(req.query.episode as string) || 0;
    if (!tmdbId) return res.status(400).json({ status: false, error: 'Parameter tmdbId required' });

    try {
      const source = await getVidzeeStreamUrl(tmdbId, type, season, episode);
      if (!source) return res.status(404).json({ status: false, error: 'No VidZee source available' });

      const download = req.query.download === '1' || req.query.download === 'true';
      const filename = (req.query.filename as string) || `movie-${tmdbId}.mp4`;

      console.log(`[vidzee] ${download ? 'download' : 'stream'} ${tmdbId} via ${source.server} (${source.language})`);
      return streamRemux(res, source.url, { download, filename });
    } catch (e: any) {
      if (!res.headersSent) res.status(502).json({ status: false, error: e.message });
    }
  });

  console.log('✅ VidZee Movie Routes Registered:');
  console.log('  GET /api/v2/movies/search?q=Avatar');
  console.log('  GET /api/v2/movies/vidzee/sources/19995');
  console.log('  GET /api/v2/movies/vidzee/stream/19995');
  console.log('  GET /api/v2/movies/vidzee/download/19995');
  console.log('  GET /api/v2/movies/stream?tmdbId=19995');
}
