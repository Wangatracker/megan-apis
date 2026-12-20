// InnerTube client — YouTube Music's private API.
// No API key, no login. WEB_REMIX for browse, ANDROID_MUSIC for search/next/player.
// Upgrades vs ytm: 3-try retry, err.cause logging, visitor harvest.

const BASE = "https://youtubei.googleapis.com/youtubei/v1";

const CLIENTS = {
  WEB_REMIX:     { clientName: "WEB_REMIX",     clientVersion: "1.20241101.01.00" },
  ANDROID_MUSIC: { clientName: "ANDROID_MUSIC", clientVersion: "9.46.55" },
} as const;

export type ClientName = keyof typeof CLIENTS;

let visitorData: string | null = null;
let visitorHarvested = false;

function context(clientName: ClientName) {
  const client: Record<string, string> = { ...CLIENTS[clientName] };
  if (visitorData) client.visitorData = visitorData;
  return { client };
}

export interface InnertubeResponse<T = any> {
  status: number;
  data: T;
}

const RETRY_DELAYS_MS = [300, 900, 2700];

export async function post<T = any>(
  endpoint: string,
  body: Record<string, any>,
  clientName: ClientName = "WEB_REMIX",
): Promise<InnertubeResponse<T>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-GOOG-API-FORMAT-VERSION": "2",
  };
  if (visitorData) headers["X-Goog-Visitor-Id"] = visitorData;

  const payload = JSON.stringify({ ...body, context: context(clientName) });

  let lastErr: any;
  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length + 1; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(BASE + endpoint, {
        method: "POST",
        headers,
        body: payload,
        signal: ctrl.signal,
      });
      const data: any = await res.json().catch(() => ({}));
      const vd = data?.responseContext?.visitorData;
      if (vd && vd !== visitorData) visitorData = vd;
      return { status: res.status, data };
    } catch (err: any) {
      lastErr = err;
      const cause = err?.cause?.code || err?.cause?.message || err?.name || "";
      console.error(
        `[innertube] attempt ${attempt + 1} failed: ${endpoint} ` +
          `err=${err?.message || err} cause=${cause}`,
      );
      if (attempt < RETRY_DELAYS_MS.length) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export async function harvestVisitor(): Promise<void> {
  if (visitorHarvested) return;
  visitorHarvested = true;
  try {
    await post("/search", { query: "music" }, "WEB_REMIX");
  } catch (e: any) {
    console.warn("[innertube] visitor harvest failed (catalogue still works):", e?.message);
  }
}
