// YouTube Music streaming API — V2.
// Catalogue via InnerTube, streaming via megan-apis's provider chain.
// Does NOT touch the existing YouTube search in lib/scraper.ts.

import type { Request, Response } from "express";
import { post, harvestVisitor } from "./innertube";
import {
  tabSections, secondarySections, parseShelvesFromSections,
  parseHeader, parseMoods, parseQueue, parseSuggestions,
  lyricsBrowseIdOf, parseLyricsPage,
} from "./parse";
import {
  cacheGet, cacheSet, cacheSetLyrics,
  getMoodParams, setMoodParams, persistMoodParams,
} from "./cache";
import { getDownloadInfo, extractVideoId } from "../../lib/scraper";

const PROVIDER = "Megan APIs v3.6.4 | Tracker Wanga | Megan Tech";
const VERSION = "v2";

function ok(res: Response, result: any) {
  return res.json({ status: true, provider: PROVIDER, version: VERSION, result });
}
function fail(res: Response, error: string, code = 500) {
  return res.status(code).json({ status: false, provider: PROVIDER, version: VERSION, error });
}

// ─── catalogue helper ────────────────────────────────────────────────
async function browsePage(browseId: string, params?: string): Promise<any> {
  const key = `browse:${browseId}:${params || ""}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  const body: any = { browseId };
  if (params) body.params = params;
  const { status, data } = await post("/browse", body, "WEB_REMIX");
  if (status !== 200 || data?.error) {
    throw new Error(`YouTube browse failed: ${data?.error?.message || "HTTP " + status}`);
  }
  cacheSet(key, data);
  return data;
}

// ─── search ──────────────────────────────────────────────────────────
async function searchHandler(req: Request, res: Response) {
  const q = ((req.query.q as string) || "").trim();
  if (!q) return fail(res, "Parameter 'q' required", 400);
  const key = `search:${q.toLowerCase()}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const { status, data } = await post("/search", { query: q }, "WEB_REMIX");
    if (status !== 200 || data?.error) {
      return fail(res, `YouTube search failed: ${data?.error?.message || "HTTP " + status}`, 502);
    }
    const shelves = parseShelvesFromSections(tabSections(data));
    const results: any[] = [];
    let topResult: any = null;
    for (const shelf of shelves) {
      if (shelf.topResult) topResult = shelf.topResult;
      for (const item of shelf.items || []) results.push(item);
    }
    const out = { query: q, count: results.length, topResult, results };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) {
    return fail(res, `YouTube search failed: ${e.message}`, 502);
  }
}

// ─── suggestions ─────────────────────────────────────────────────────
async function suggestionsHandler(req: Request, res: Response) {
  const q = ((req.query.q as string) || "").trim();
  if (!q) return fail(res, "Parameter 'q' required", 400);
  const key = `suggestions:${q.toLowerCase()}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const { status, data } = await post("/music/get_search_suggestions", { input: q }, "WEB_REMIX");
    if (status !== 200 || data?.error) {
      return fail(res, `YouTube suggestions failed: ${data?.error?.message || "HTTP " + status}`, 502);
    }
    const out = { query: q, suggestions: parseSuggestions(data) };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) {
    return fail(res, `YouTube suggestions failed: ${e.message}`, 502);
  }
}

// ─── generic browse pages ────────────────────────────────────────────
function makeBrowseHandler(browseId: string, cacheKey: string) {
  return async (_req: Request, res: Response) => {
    const key = `page:${cacheKey}`;
    const hit = cacheGet(key);
    if (hit) return ok(res, hit);
    try {
      const data = await browsePage(browseId);
      const shelves = parseShelvesFromSections(tabSections(data));
      const out = { shelves };
      cacheSet(key, out);
      return ok(res, out);
    } catch (e: any) {
      return fail(res, e.message, 502);
    }
  };
}

// ─── artist / album / playlist ───────────────────────────────────────
async function artistHandler(req: Request, res: Response) {
  const id = (req.params.id || "").trim();
  if (!id) return fail(res, "Missing artist id", 400);
  const key = `artist:${id}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const data = await browsePage(id);
    const header = parseHeader(data);
    const shelves = parseShelvesFromSections(tabSections(data));
    const out = { id, name: header.title, subtitle: header.subtitle, thumbnail: header.thumbnail, shelves };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, e.message, 502); }
}

async function albumHandler(req: Request, res: Response) {
  const id = (req.params.id || "").trim();
  if (!id) return fail(res, "Missing album id", 400);
  const key = `album:${id}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const data = await browsePage(id);
    const header = parseHeader(data);
    const shelves = parseShelvesFromSections(secondarySections(data));
    const tracks: any[] = [];
    const related: any[] = [];
    for (const shelf of shelves) {
      if (!tracks.length) { for (const item of shelf.items || []) tracks.push(item); }
      else related.push(shelf);
    }
    const out = {
      id, title: header.title, subtitle: header.subtitle,
      description: header.description || "", thumbnail: header.thumbnail,
      count: tracks.length, tracks, related,
    };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, e.message, 502); }
}

async function playlistHandler(req: Request, res: Response) {
  const raw = (req.params.id || "").trim();
  if (!raw) return fail(res, "Missing playlist id", 400);
  const browseId = raw.startsWith("VL") ? raw : "VL" + raw;
  const key = `playlist:${browseId}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const data = await browsePage(browseId);
    const header = parseHeader(data);
    const shelves = parseShelvesFromSections(secondarySections(data));
    const tracks: any[] = [];
    for (const shelf of shelves) for (const item of shelf.items || []) tracks.push(item);
    const out = {
      id: browseId.replace(/^VL/, ""), playlistId: browseId,
      title: header.title, subtitle: header.subtitle,
      description: header.description || "", thumbnail: header.thumbnail,
      count: tracks.length, tracks,
    };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, e.message, 502); }
}

// ─── moods ───────────────────────────────────────────────────────────
async function moodsListHandler(_req: Request, res: Response) {
  const key = "moods:list";
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const data = await browsePage("FEmusic_moods_and_genres");
    const moods = parseMoods(data);
    let dirty = false;
    for (const m of moods) {
      if (m.params && m.name) { setMoodParams(m.name, m.params); dirty = true; }
    }
    if (dirty) persistMoodParams();
    const out = { count: moods.length, moods };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, e.message, 502); }
}

async function moodPageHandler(req: Request, res: Response) {
  const raw = (req.params.id || "").trim();
  if (!raw) return fail(res, "Missing mood id", 400);
  const byName = getMoodParams(raw);
  const params = byName || raw;
  const key = `mood:${params}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const data = await browsePage("FEmusic_moods_and_genres_category", params);
    const shelves = parseShelvesFromSections(tabSections(data));
    const out = { mood: raw, shelves };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, e.message, 502); }
}

// ─── queue / next ────────────────────────────────────────────────────
async function nextHandler(req: Request, res: Response) {
  const videoId = ((req.query.videoId as string) || "").trim();
  const playlistId = ((req.query.playlistId as string) || "").trim();
  if (!videoId) return fail(res, "Parameter 'videoId' required", 400);
  const key = `next:${videoId}:${playlistId}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const body: any = { videoId };
    if (playlistId) body.playlistId = playlistId;
    const { status, data } = await post("/next", body, "WEB_REMIX");
    if (status !== 200 || data?.error) {
      return fail(res, `YouTube next failed: ${data?.error?.message || "HTTP " + status}`, 502);
    }
    const { items, current, autoplay } = parseQueue(data);
    const mode = !playlistId ? "song" : playlistId.startsWith("RDAMVM") ? "radio" : "playlist";
    const out = {
      videoId, playlistId: playlistId || "", mode, autoplay,
      count: items.length, current, queue: items,
    };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, `YouTube next failed: ${e.message}`, 502); }
}

// ─── lyrics ──────────────────────────────────────────────────────────
async function lyricsHandler(req: Request, res: Response) {
  const videoId = (req.params.id || "").trim();
  if (!videoId) return fail(res, "Missing track id", 400);
  const key = `lyrics:${videoId}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);
  try {
    const { status, data } = await post("/next", { videoId }, "WEB_REMIX");
    if (status !== 200 || data?.error) {
      return fail(res, `YouTube next failed: ${data?.error?.message || "HTTP " + status}`, 502);
    }
    const browseId = lyricsBrowseIdOf(data);
    if (!browseId) return fail(res, "No lyrics for this track", 404);
    const { status: bStatus, data: bData } = await post("/browse", { browseId }, "WEB_REMIX");
    if (bStatus !== 200 || bData?.error) {
      return fail(res, `YouTube lyrics page failed: ${bData?.error?.message || "HTTP " + bStatus}`, 502);
    }
    const page = parseLyricsPage(bData);
    if (!page) return fail(res, "No lyrics for this track", 404);
    const lines = page.lyrics.split("\n");
    const out: any = {
      videoId, lyrics: page.lyrics, lines,
      line_count: lines.filter((l) => l.trim()).length,
      source: page.source || "",
    };
    try {
      const { items } = parseQueue(data);
      const cur = (items || []).find((i: any) => i.videoId === videoId);
      if (cur) { out.title = cur.title || ""; out.artist = cur.artist || ""; }
    } catch (_) {}
    cacheSetLyrics(key, out);
    return ok(res, out);
  } catch (e: any) { return fail(res, `YouTube lyrics failed: ${e.message}`, 502); }
}

// ─── streaming: provider chain (megan-apis) ──────────────────────────
async function streamHandler(req: Request, res: Response) {
  const videoId = (req.params.videoId || "").trim();
  const format = ((req.query.format as string) || "mp3").toLowerCase();
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return fail(res, "Invalid video ID (expected 11 chars)", 400);
  }
  if (format !== "mp3" && format !== "mp4") {
    return fail(res, "Invalid format (use mp3 or mp4)", 400);
  }
  try {
    const info = await getDownloadInfo(`https://www.youtube.com/watch?v=${videoId}`, format);
    if (!info.success) return fail(res, info.error || "All download providers failed", 502);
    return ok(res, {
      videoId,
      title: info.title,
      format: info.format,
      quality: info.quality,
      streamUrl: info.downloadUrl,
      provider: info.provider,
      thumbnail: info.thumbnail,
      youtubeUrl: info.youtubeUrl,
      note: "Stream URLs expire (typically 1–6h). Re-resolve right before playback; never cache.",
    });
  } catch (e: any) { return fail(res, `Stream failed: ${e.message}`, 502); }
}

// ─── combined player ─────────────────────────────────────────────────
async function playerHandler(req: Request, res: Response) {
  const videoId = (req.params.videoId || "").trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return fail(res, "Invalid video ID (expected 11 chars)", 400);
  }
  try {
    // Try InnerTube first (works from residential IPs / logged-in sessions)
    let innerTubeStatus = "UNKNOWN";
    let innerTubeStreams: any[] = [];
    try {
      const { data } = await post("/player", { videoId }, "ANDROID_MUSIC");
      innerTubeStatus = data?.playabilityStatus?.status || "UNKNOWN";
      const sd = data?.streamingData;
      if (sd) {
        for (const f of [...(sd.formats || []), ...(sd.adaptiveFormats || [])]) {
          if (!f.url) continue;
          innerTubeStreams.push({
            itag: f.itag,
            mimeType: f.mimeType || "",
            bitrate: f.bitrate || 0,
            url: f.url,
          });
        }
      }
    } catch (_) { /* ignore — fall through to provider chain */ }

    if (innerTubeStreams.length > 0) {
      return ok(res, {
        videoId,
        source: "innertube",
        playability: innerTubeStatus,
        audio_available: true,
        formats: innerTubeStreams,
        note: "InnerTube audio URLs — expire ~6h, IP-bound, resolve fresh.",
      });
    }

    // Fall back to megan-apis provider chain
    const info = await getDownloadInfo(`https://www.youtube.com/watch?v=${videoId}`, "mp3");
    if (info.success) {
      return ok(res, {
        videoId,
        source: "provider-chain",
        playability: innerTubeStatus,
        audio_available: true,
        stream: {
          url: info.downloadUrl,
          provider: info.provider,
          quality: info.quality,
          format: info.format,
        },
        thumbnail: info.thumbnail,
        title: info.title,
        note: "InnerTube blocked from this IP; stream comes from provider chain.",
      });
    }

    return fail(res, `No stream source available. InnerTube: ${innerTubeStatus}. Provider chain: ${info.error}`, 502);
  } catch (e: any) { return fail(res, `Player failed: ${e.message}`, 502); }
}

// ─── health / info ───────────────────────────────────────────────────
async function infoHandler(_req: Request, res: Response) {
  return ok(res, {
    name: "YouTube Music Streaming API",
    version: VERSION,
    endpoints: {
      search: "/api/v2/music/search?q=",
      suggestions: "/api/v2/music/suggestions?q=",
      home: "/api/v2/music/home",
      explore: "/api/v2/music/explore",
      charts: "/api/v2/music/charts",
      newReleases: "/api/v2/music/new-releases",
      moods: "/api/v2/music/moods",
      moodPage: "/api/v2/music/moods/:id",
      artist: "/api/v2/music/artist/:id",
      album: "/api/v2/music/album/:id",
      playlist: "/api/v2/music/playlist/:id",
      next: "/api/v2/music/next?videoId=&playlistId=",
      lyrics: "/api/v2/music/lyrics/:videoId",
      stream: "/api/v2/music/stream/:videoId?format=mp3|mp4",
      player: "/api/v2/music/player/:videoId",
    },
  });
}

// ─── registration ────────────────────────────────────────────────────
export function registerYouTubeStreamingRoutes(app: any): void {
  // Harvest a visitor ID once on cold start (non-blocking)
  harvestVisitor().catch(() => {});

  app.get("/api/v2/music",           infoHandler);
  app.get("/api/v2/music/search",    searchHandler);
  app.get("/api/v2/music/suggestions", suggestionsHandler);
  app.get("/api/v2/music/home",      makeBrowseHandler("FEmusic_home", "home"));
  app.get("/api/v2/music/explore",   makeBrowseHandler("FEmusic_explore", "explore"));
  app.get("/api/v2/music/charts",    makeBrowseHandler("FEmusic_charts", "charts"));
  app.get("/api/v2/music/new-releases", makeBrowseHandler("FEmusic_new_releases", "new-releases"));
  app.get("/api/v2/music/moods",     moodsListHandler);
  app.get("/api/v2/music/moods/:id", moodPageHandler);
  app.get("/api/v2/music/artist/:id", artistHandler);
  app.get("/api/v2/music/album/:id", albumHandler);
  app.get("/api/v2/music/playlist/:id", playlistHandler);
  app.get("/api/v2/music/next",      nextHandler);
  app.get("/api/v2/music/lyrics/:id", lyricsHandler);
  app.get("/api/v2/music/stream/:videoId", streamHandler);
  app.get("/api/v2/music/player/:videoId", playerHandler);

  console.log("✅ YouTube Streaming V2 Routes Registered:");
  console.log("  /api/v2/music");
  console.log("  /api/v2/music/{search,suggestions,home,explore,charts,new-releases}");
  console.log("  /api/v2/music/{moods,moods/:id,artist/:id,album/:id,playlist/:id}");
  console.log("  /api/v2/music/{next,lyrics/:id,stream/:videoId,player/:videoId}");
}
