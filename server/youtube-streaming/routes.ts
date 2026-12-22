// YouTube Music streaming API — V2.
// Includes search-fallback for /next when InnerTube returns 403,
// and multi-source lyrics fallback when /next is blocked.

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
import { getDownloadInfo } from "../../lib/scraper";

const PROVIDER = "Megan APIs v3.6.4 | Tracker Wanga | Megan Tech";
const VERSION = "v2";

function ok(res: Response, result: any) {
  return res.json({ status: true, provider: PROVIDER, version: VERSION, result });
}
function fail(res: Response, error: string, code = 500) {
  return res.status(code).json({ status: false, provider: PROVIDER, version: VERSION, error });
}

// ─── External lyrics fallback (no /next needed) ──────────────────────
// Chain: LRCLIB → Unison → Genius internal API → lyrics.ovh
// All keyless. Returns { lyrics, source, title, artist } or null.

async function tryLrclib(title: string, artist: string) {
  try {
    const tryParams = async (params: Record<string, string>) => {
      const q = new URLSearchParams(params);
      const r = await fetch(`https://lrclib.net/api/search?${q.toString()}`, {
        headers: { "User-Agent": "MeganAPIs/3.7 (https://apis.megan.qzz.io)" },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return null;
      const arr: any[] = await r.json();
      return Array.isArray(arr) ? arr.find((x) => x?.plainLyrics || x?.syncedLyrics) : null;
    };
    let best: any = null;
    if (title && artist) best = await tryParams({ track_name: title, artist_name: artist });
    if (!best && title) best = await tryParams({ track_name: title });
    if (!best && title) best = await tryParams({ track_name: `${title} lyrics` });
    if (best) {
      return {
        lyrics: best.plainLyrics || (best.syncedLyrics || "").replace(/\[.*?\]\s*/g, ""),
        source: "lrclib",
        title: best.trackName || title,
        artist: best.artistName || artist,
      };
    }
  } catch {}
  return null;
}

async function tryUnison(videoId: string, title: string, artist: string) {
  // Unison's real endpoint is /lyrics (not /api/lookup).
  // Accepts: v=<videoId>, or song=<title>&artist=<artist>
  try {
    const q = new URLSearchParams();
    if (videoId) q.set("v", videoId);
    else if (title && artist) { q.set("song", title); q.set("artist", artist); }
    else return null;

    const r = await fetch(`https://unison.betterlyrics.org/lyrics?${q.toString()}`, {
      headers: { "User-Agent": "MeganAPIs/3.7 (https://apis.megan.qzz.io)" },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const j: any = await r.json();
    if (!j?.success || !j?.data?.lyrics) return null;

    let text: string = j.data.lyrics;
    const fmt = j.data.format || "plain";

    // Convert LRC/TTML to plain text
    if (fmt === "lrc") {
      text = text.replace(/\[\d{2}:\d{2}(?:\.\d{2,3})?\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
    } else if (fmt === "ttml") {
      // TTML: extract text from <p>...</p> or <span>...</span>
      text = text.replace(/<[^>]+>/g, "").replace(/\s{2,}/g, " ").trim();
    }
    if (!text || text.length < 20) return null;
    return { lyrics: text, source: "unison", title, artist };
  } catch {}
  return null;
}

async function tryGenius(title: string, artist: string) {
  // Genius JSON API returns metadata (url, id) but NOT lyrics.
  // Lyrics must be scraped from the song page HTML: <div data-lyrics-container="true">
  try {
    const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    const query = `${title} ${artist}`.trim();
    if (!query) return null;

    // Step 1: search → find song hit with URL
    const searchRes = await fetch(
      `https://genius.com/api/search/multi?per_page=5&q=${encodeURIComponent(query)}`,
      { headers: { "User-Agent": UA, "Accept": "application/json" }, signal: AbortSignal.timeout(8000) },
    );
    if (!searchRes.ok) return null;
    const searchJson: any = await searchRes.json();
    const sections: any[] = searchJson?.response?.sections || [];
    let songHit: any = null;
    for (const section of sections) {
      if (section?.type === "song" && section?.hits?.length) {
        songHit = section.hits[0]?.result;
        break;
      }
    }
    if (!songHit?.url) return null;

    // Step 2: fetch song page HTML and extract lyrics divs
    const pageRes = await fetch(songHit.url, {
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!pageRes.ok) return null;
    const html = await pageRes.text();

    // Extract all <div data-lyrics-container="true">...</div> blocks
    // Genius splits lyrics into multiple containers (verses/chorus)
    const parts: string[] = [];
    const marker = 'data-lyrics-container="true"';
    let searchFrom = 0;
    while (true) {
      const idx = html.indexOf(marker, searchFrom);
      if (idx === -1) break;
      // Find the opening <div> tag before marker
      const tagStart = html.lastIndexOf("<div", idx);
      if (tagStart === -1) break;
      // Walk forward tracking div depth to find matching </div>
      let depth = 0;
      let pos = tagStart;
      let endPos = -1;
      while (pos < html.length) {
        if (html.startsWith("<div", pos)) { depth++; pos += 4; }
        else if (html.startsWith("</div>", pos)) {
          depth--;
          pos += 6;
          if (depth === 0) { endPos = pos; break; }
        } else { pos++; }
      }
      if (endPos === -1) break;
      parts.push(html.slice(tagStart, endPos));
      searchFrom = idx + marker.length;
    }

    if (!parts.length) return null;

    // Convert HTML to plain text
    let lyrics = parts.join("\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!lyrics || lyrics.length < 20) return null;

    return {
      lyrics,
      source: "genius",
      title: songHit.title || title,
      artist: songHit.primary_artist?.name || artist,
    };
  } catch {}
  return null;
}

async function tryLyricsOvh(title: string, artist: string) {
  try {
    if (!artist) return null; // lyrics.ovh needs both
    const r = await fetch(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (!r.ok) return null;
    const j: any = await r.json();
    if (j?.lyrics && j.lyrics.length > 20) {
      return { lyrics: j.lyrics, source: "lyrics.ovh", title, artist };
    }
  } catch {}
  return null;
}

async function fetchFallbackLyrics(title: string, artist: string, videoId?: string) {
  // 1) LRCLIB (most reliable for mainstream music)
  let r = await tryLrclib(title, artist);
  if (r) return r;

  // 2) Unison (keyless, can use videoId directly)
  r = await tryUnison(videoId || "", title, artist);
  if (r) return r;

  // 3) Genius internal API (huge database, no auth)
  r = await tryGenius(title, artist);
  if (r) return r;

  // 4) lyrics.ovh (simple artist/title endpoint)
  r = await tryLyricsOvh(title, artist);
  if (r) return r;

  return null;
}

// ─── Catalogue browse helper ─────────────────────────────────────────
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

// ─── Search ──────────────────────────────────────────────────────────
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

// ─── Suggestions ─────────────────────────────────────────────────────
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

// ─── Browse pages ────────────────────────────────────────────────────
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

// ─── Artist / album / playlist ───────────────────────────────────────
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

// ─── Moods ───────────────────────────────────────────────────────────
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

// ─── Next / queue — with search fallback when InnerTube /next returns 403 ─
async function nextHandler(req: Request, res: Response) {
  const videoId = ((req.query.videoId as string) || "").trim();
  const playlistId = ((req.query.playlistId as string) || "").trim();
  if (!videoId) return fail(res, "Parameter 'videoId' required", 400);

  const key = `next:${videoId}:${playlistId}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);

  // ─── Try primary /next first ───────────────────────────────────
  try {
    const body: any = { videoId };
    if (playlistId) body.playlistId = playlistId;
    const { status, data } = await post("/next", body, "WEB_REMIX");
    if (status === 200 && !data?.error) {
      const { items, current, autoplay } = parseQueue(data);
      const mode = !playlistId ? "song" : playlistId.startsWith("RDAMVM") ? "radio" : "playlist";
      const out = {
        videoId, playlistId: playlistId || "", mode, autoplay,
        count: items.length, current, queue: items, source: "innertube",
      };
      cacheSet(key, out);
      return ok(res, out);
    }
  } catch (e: any) {
    console.log(`[next] InnerTube /next failed (${e?.message}) — using search fallback`);
  }

  // ─── Fallback: /player to get title+artist, then /search ────────
  try {
    const playerRes = await post("/player", { videoId }, "ANDROID_MUSIC");
    const details = playerRes?.data?.videoDetails || {};
    const title: string = details.title || "";
    const author: string = details.author || "";

    // If we still have no title, fall back to oEmbed
    let q = `${title} ${author}`.trim();
    if (!q) {
      try {
        const oembed = await fetch(
          `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
        );
        if (oembed.ok) {
          const j: any = await oembed.json();
          q = `${j.title || ""} ${j.author_name || ""}`.trim();
        }
      } catch {}
    }
    if (!q) q = videoId;

    const searchRes = await post("/search", { query: q }, "WEB_REMIX");
    const shelves = parseShelvesFromSections(tabSections(searchRes.data));
    const items: any[] = [];
    for (const s of shelves) {
      for (const it of s.items || []) {
        if (it?.videoId && it.videoId !== videoId) {
          items.push({
            videoId: it.videoId,
            title: it.title || "Unknown",
            artist: it.artists?.[0]?.name || "",
            byline: it.artists?.[0]?.name || "",
            duration: it.duration || "",
            duration_seconds: it.duration_seconds || 0,
            thumbnail: it.thumbnail || "",
            playlistId: "",
            index: items.length,
          });
        }
        if (items.length >= 30) break;
      }
      if (items.length >= 30) break;
    }

    const out = {
      videoId, playlistId: "", mode: "search-fallback",
      autoplay: true, count: items.length,
      current: { videoId, playlistId: "" },
      queue: items, source: "search-fallback",
    };
    cacheSet(key, out);
    return ok(res, out);
  } catch (e: any) {
    return fail(res, `Next failed: ${e.message}`, 502);
  }
}

// ─── Lyrics — with LRCLIB / lyrics.ovh fallback when /next is 403 ────
async function lyricsHandler(req: Request, res: Response) {
  const videoId = (req.params.id || "").trim();
  if (!videoId) return fail(res, "Missing track id", 400);
  const titleQ = ((req.query.title as string) || "").trim();
  let artistQ = ((req.query.artist as string) || "").trim();
  // Strip common type words that aren't artist names
  const stripWords = new Set([
    "unknown", "video", "song", "album", "single", "ep", "playlist",
    "artist", "mix", "track", "audio", "official", "lyric", "lyrics",
    "music", "vevo", "topic", "channel", "",
  ]);
  if (stripWords.has(artistQ.toLowerCase())) artistQ = "";

  const key = `lyrics:${videoId}`;
  const hit = cacheGet(key);
  if (hit) return ok(res, hit);

  // ─── Try InnerTube /next → /browse first (fast when it works) ───
  try {
    const { status, data } = await post("/next", { videoId }, "WEB_REMIX");
    if (status === 200 && !data?.error) {
      const browseId = lyricsBrowseIdOf(data);
      if (browseId) {
        const { status: bStatus, data: bData } = await post("/browse", { browseId }, "WEB_REMIX");
        if (bStatus === 200 && !bData?.error) {
          const page = parseLyricsPage(bData);
          if (page) {
            const lines = page.lyrics.split("\n");
            const out: any = {
              videoId, lyrics: page.lyrics, lines,
              line_count: lines.filter((l) => l.trim()).length,
              source: page.source || "innertube",
            };
            try {
              const { items } = parseQueue(data);
              const cur = (items || []).find((i: any) => i.videoId === videoId);
              if (cur) { out.title = cur.title || ""; out.artist = cur.artist || ""; }
            } catch {}
            cacheSetLyrics(key, out);
            return ok(res, out);
          }
        }
      }
    }
  } catch (e: any) {
    console.log(`[lyrics] InnerTube path failed (${e?.message}) — using external fallback`);
  }

  // ─── Fallback: external lyrics APIs (title+artist from query, or /player)
  let title = titleQ;
  let artist = artistQ;
  if (!title || !artist) {
    try {
      const playerRes = await post("/player", { videoId }, "ANDROID_MUSIC");
      const details = playerRes?.data?.videoDetails || {};
      title = title || details.title || "";
      artist = artist || details.author || "";
    } catch {}
  }

  if (title) {
    const ext = await fetchFallbackLyrics(title, artist, videoId);
    if (ext) {
      const lines = ext.lyrics.split("\n");
      const out = {
        videoId,
        lyrics: ext.lyrics,
        lines,
        line_count: lines.filter((l) => l.trim()).length,
        source: ext.source,
        title: ext.title,
        artist: ext.artist,
      };
      cacheSetLyrics(key, out);
      return ok(res, out);
    }
  }

  return fail(res, "No lyrics available for this track", 404);
}

// ─── Streaming (provider chain) ──────────────────────────────────────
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

// ─── Combined player ─────────────────────────────────────────────────
async function playerHandler(req: Request, res: Response) {
  const videoId = (req.params.videoId || "").trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return fail(res, "Invalid video ID (expected 11 chars)", 400);
  }
  try {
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
    } catch {}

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

// ─── Health / info ───────────────────────────────────────────────────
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
      lyrics: "/api/v2/music/lyrics/:videoId?title=&artist=",
      stream: "/api/v2/music/stream/:videoId?format=mp3|mp4",
      player: "/api/v2/music/player/:videoId",
    },
  });
}

// ─── Registration ────────────────────────────────────────────────────
export function registerYouTubeStreamingRoutes(app: any): void {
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

  console.log("✅ YouTube Streaming V2 Routes Registered (with fallbacks)");
}
