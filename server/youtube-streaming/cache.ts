// Shared in-memory cache + persisted mood params.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import path from "path";

const CACHE_TTL_MS = 5 * 60 * 1000;
const LYRICS_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE = 500;

interface Entry { data: any; ts: number; ttl: number; }
const cache = new Map<string, Entry>();

export function cacheGet(key: string): any | null {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() - e.ts > e.ttl) { cache.delete(key); return null; }
  return e.data;
}

export function cacheSet(key: string, data: any, ttlMs: number = CACHE_TTL_MS): void {
  if (cache.size >= MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, { data, ts: Date.now(), ttl: ttlMs });
}

export function cacheSetLyrics(key: string, data: any): void {
  cacheSet(key, data, LYRICS_TTL_MS);
}

// ─── mood params persistence ─────────────────────────────────────────
const MOODS_FILE = path.join(process.cwd(), "data", "ytmusic-moods.json");
let moodParams: Map<string, string> | null = null;

function loadMoodParams(): Map<string, string> {
  if (moodParams) return moodParams;
  moodParams = new Map();
  try {
    if (existsSync(MOODS_FILE)) {
      const raw = JSON.parse(readFileSync(MOODS_FILE, "utf8"));
      for (const [k, v] of Object.entries(raw || {})) moodParams.set(k, String(v));
    }
  } catch (e: any) {
    console.warn("[cache] failed to load mood params:", e?.message);
  }
  return moodParams;
}

export function getMoodParams(name: string): string | null {
  return loadMoodParams().get(name.toLowerCase()) || null;
}

export function setMoodParams(name: string, params: string): void {
  if (!params) return;
  loadMoodParams().set(name.toLowerCase(), params);
}

export function persistMoodParams(): void {
  const dir = path.dirname(MOODS_FILE);
  if (!existsSync(dir)) { try { mkdirSync(dir, { recursive: true }); } catch {} }
  const obj: Record<string, string> = {};
  for (const [k, v] of loadMoodParams()) obj[k] = v;
  try {
    writeFileSync(MOODS_FILE, JSON.stringify(obj, null, 2));
  } catch (e: any) {
    console.warn("[cache] failed to persist mood params:", e?.message);
  }
}
