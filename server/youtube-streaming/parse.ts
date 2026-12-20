// Response parsers for the classic WEB_REMIX shelf format.
// Ported from ytm/src/parse.js — cleaned and typed.

export interface Run {
  text: string;
  videoId?: string;
  playlistId?: string;
  browseId?: string;
  params?: string;
  pageType?: string;
  query?: string;
}

export interface Artist { name: string; id: string; }

export interface Track {
  id: string;
  type: string;
  title: string;
  artists: Artist[];
  album: string;
  duration: string;
  duration_seconds: number;
  thumbnail: string;
  videoId?: string;
  plays?: string;
  browseId?: string;
  rank?: number;
  albumId?: string;
}

export interface QueueItem {
  videoId: string;
  title: string;
  artist: string;
  byline: string;
  duration: string;
  duration_seconds: number;
  thumbnail: string;
  playlistId: string;
  index: number | null;
}

export interface Card {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  artists: Artist[];
  thumbnail: string;
}

export interface Shelf {
  title: string;
  subtitle: string;
  items: any[];
  playlistId?: string;
  topResult?: any;
}

export interface Header {
  title: string;
  subtitle: string;
  thumbnail: string;
  description?: string;
  secondSubtitle?: string;
}

function pageTypeOf(ep: any): string {
  if (!ep || !ep.browseEndpoint) return "";
  const be = ep.browseEndpoint;
  if (be.browsePageType) return be.browsePageType;
  const cfg =
    be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig ||
    be.browseEndpointContextMusicConfig ||
    {};
  return cfg.pageType || "";
}

export function runsOf(t: any): Run[] {
  if (!t || !Array.isArray(t.runs)) return [];
  return t.runs.map((r: any) => {
    const out: Run = { text: r.text || "" };
    const ep = r.navigationEndpoint || {};
    if (ep.watchEndpoint) {
      out.videoId = ep.watchEndpoint.videoId || "";
      if (ep.watchEndpoint.playlistId) out.playlistId = ep.watchEndpoint.playlistId;
    }
    if (ep.browseEndpoint) {
      out.browseId = ep.browseEndpoint.browseId || "";
      if (ep.browseEndpoint.params) out.params = ep.browseEndpoint.params;
      const pt = pageTypeOf(ep);
      if (pt) out.pageType = pt;
    }
    if (ep.searchEndpoint) out.query = ep.searchEndpoint.query || "";
    return out;
  });
}

export function textOf(t: any): string {
  return runsOf(t).map((r) => r.text).join("");
}

export function bestThumb(t: any): string {
  const list =
    t?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    t?.thumbnail?.thumbnails ||
    [];
  if (!list.length) return "";
  let best = list[0];
  for (const th of list) if ((th.width || 0) > (best.width || 0)) best = th;
  return best.url || "";
}

export function durationToSeconds(s: string): number {
  if (!s) return 0;
  const parts = String(s).split(":").map((p) => parseInt(p, 10) || 0);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function artistsFromRuns(runs: Run[]): Artist[] {
  const artists: Artist[] = [];
  for (const r of runs) {
    if (!r.text || !r.browseId) continue;
    if (r.pageType && r.pageType !== "MUSIC_PAGE_TYPE_ARTIST") continue;
    artists.push({ name: r.text, id: r.browseId });
  }
  return artists;
}

function albumFromRuns(runs: Run[]): { name: string; id: string } | null {
  const run = runs.find((r) => r.pageType === "MUSIC_PAGE_TYPE_ALBUM");
  return run ? { name: run.text, id: run.browseId || "" } : null;
}

export function parseTrack(item: any): Track | null {
  const r = item.musicResponsiveListItemRenderer || item;
  if (!r) return null;
  const flex = r.flexColumns || [];
  const col = (i: number) => flex[i]?.musicResponsiveListItemFlexColumnRenderer || {};
  const titleRuns = runsOf(col(0).text);
  const artistRuns = runsOf(col(1).text);
  const albumRuns = runsOf(col(2).text);
  const fixed = (r.fixedColumns || []).map((f: any) =>
    textOf(f.musicResponsiveListItemFixedColumnRenderer?.text),
  );

  let videoId = r.playlistItemData?.videoId || "";
  const titleRun = titleRuns.find((x) => x.videoId) || titleRuns.find((x) => x.browseId);
  if (!videoId && titleRun?.videoId) videoId = titleRun.videoId;

  const typeByWord: Record<string, string> = {
    Song: "song", Artist: "artist", Album: "album",
    Single: "album", EP: "album", Playlist: "playlist", Video: "video",
  };
  const subFirst = artistRuns[0]?.text || "";
  let type = typeByWord[subFirst] || "";

  const navEp = r.navigationEndpoint || {};
  const navPt = pageTypeOf(navEp);
  const navBrowseId = navEp?.browseEndpoint?.browseId || "";
  const linkPt = titleRun?.pageType || navPt;
  const linkBrowseId = titleRun?.browseId || navBrowseId;

  if (!type) {
    if (linkPt === "MUSIC_PAGE_TYPE_ARTIST") type = "artist";
    else if (linkPt === "MUSIC_PAGE_TYPE_ALBUM") type = "album";
    else if (linkPt === "MUSIC_PAGE_TYPE_PLAYLIST") type = "playlist";
    else if (linkBrowseId.startsWith("UC")) type = "artist";
    else if (linkBrowseId.startsWith("MPRE")) type = "album";
    else if (/^(VL|PL|RD)/.test(linkBrowseId)) type = "playlist";
    else type = "song";
  }

  const id = videoId || linkBrowseId || "";
  const durationText = fixed[0] || "";
  const rankCol = r.customIndexColumn?.musicCustomIndexColumnRenderer;
  const rank = rankCol ? parseInt(textOf(rankCol.text), 10) || undefined : undefined;

  const albumFromCol = albumFromRuns(artistRuns);
  const col2Text = textOf(col(2).text);
  let albumName = "";
  let plays = "";
  if (albumFromCol) albumName = albumFromCol.name;
  else if (/plays|views/i.test(col2Text)) plays = col2Text;
  else if (col2Text) albumName = col2Text;

  const track: Track = {
    id, type,
    title: textOf(col(0).text),
    artists: artistsFromRuns(artistRuns),
    album: albumName,
    duration: durationText,
    duration_seconds: durationToSeconds(durationText),
    thumbnail: bestThumb(r.thumbnail),
  };
  if (videoId) track.videoId = videoId;
  if (plays) track.plays = plays;
  if (type !== "song" && linkBrowseId) track.browseId = linkBrowseId;
  if (rank) track.rank = rank;
  const albumRun = albumRuns.find((x) => x.browseId) || albumFromCol;
  if (albumRun) track.albumId = (albumRun as any).browseId || (albumRun as any).id;
  return track;
}

export function parseQueueItem(item: any): QueueItem | null {
  const r = item.playlistPanelVideoRenderer || item;
  if (!r) return null;
  const byline = runsOf(r.longBylineText);
  const artist = runsOf(r.shortBylineText)[0]?.text || byline[0]?.text || "";
  const durationText = textOf(r.lengthText);
  return {
    videoId: r.videoId || "",
    title: textOf(r.title),
    artist,
    byline: textOf(r.longBylineText),
    duration: durationText,
    duration_seconds: durationToSeconds(durationText),
    thumbnail: bestThumb(r.thumbnail),
    playlistId: r.navigationEndpoint?.watchEndpoint?.playlistId || "",
    index: r.navigationEndpoint?.watchEndpoint?.index ?? null,
  };
}

export function parseCard(item: any): Card | null {
  const r = item.musicTwoRowItemRenderer || item;
  if (!r) return null;
  const subRuns = runsOf(r.subtitle);
  const ep = r.navigationEndpoint || {};
  let type = "unknown";
  let id = "";
  if (ep.watchEndpoint) {
    type = "song"; id = ep.watchEndpoint.videoId || "";
  } else if (ep.browseEndpoint) {
    id = ep.browseEndpoint.browseId || "";
    const pt = pageTypeOf(ep);
    if (pt === "MUSIC_PAGE_TYPE_ARTIST") type = "artist";
    else if (pt === "MUSIC_PAGE_TYPE_ALBUM") type = "album";
    else if (pt === "MUSIC_PAGE_TYPE_PLAYLIST") type = "playlist";
    else if (id.startsWith("UC")) type = "artist";
    else if (id.startsWith("MPRE")) type = "album";
    else if (/^(VL|PL|RD)/.test(id)) type = "playlist";
  }
  return {
    id, type,
    title: textOf(r.title),
    subtitle: textOf(r.subtitle),
    artists: subRuns
      .filter((x) => x.text && x.browseId && (!x.pageType || x.pageType === "MUSIC_PAGE_TYPE_ARTIST"))
      .map((x) => ({ name: x.text, id: x.browseId! })),
    thumbnail: bestThumb(r.thumbnailRenderer),
  };
}

function shelfTitle(renderer: any): { title: string; subtitle: string } {
  const h = renderer.header || {};
  const basic = h.musicCarouselShelfBasicHeaderRenderer;
  if (basic) return { title: textOf(basic.title), subtitle: textOf(basic.strapline) };
  const shelf = h.musicShelfHeaderRenderer;
  if (shelf) return { title: textOf(shelf.title), subtitle: "" };
  return { title: "", subtitle: "" };
}

export function parseItem(wrapped: any): any {
  if (!wrapped || typeof wrapped !== "object") return null;
  if (wrapped.musicResponsiveListItemRenderer) return parseTrack(wrapped);
  if (wrapped.musicTwoRowItemRenderer) return parseCard(wrapped);
  if (wrapped.playlistPanelVideoRenderer) return parseQueueItem(wrapped);
  if (wrapped.musicNavigationButtonRenderer) {
    const b = wrapped.musicNavigationButtonRenderer;
    const ep = b.clickCommand?.browseEndpoint || {};
    return {
      type: ep.browseId === "FEmusic_moods_and_genres_category" ? "mood" : "link",
      name: textOf(b.buttonText),
      browseId: ep.browseId || "",
      params: ep.params || "",
    };
  }
  return null;
}

export function parseShelf(section: any): Shelf | null {
  if (section.musicCarouselShelfRenderer) {
    const sh = section.musicCarouselShelfRenderer;
    const { title, subtitle } = shelfTitle(sh);
    return { title, subtitle, items: (sh.contents || []).map(parseItem).filter(Boolean) };
  }
  if (section.musicShelfRenderer) {
    const sh = section.musicShelfRenderer;
    const { title, subtitle } = shelfTitle(sh);
    return { title, subtitle, items: (sh.contents || []).map(parseItem).filter(Boolean) };
  }
  if (section.musicPlaylistShelfRenderer) {
    const sh = section.musicPlaylistShelfRenderer;
    return {
      title: "", subtitle: "",
      playlistId: sh.playlistId || "",
      items: (sh.contents || []).map(parseItem).filter(Boolean),
    };
  }
  if (section.gridRenderer) {
    const g = section.gridRenderer;
    return { title: "", subtitle: "", items: (g.items || []).map(parseItem).filter(Boolean) };
  }
  if (section.itemSectionRenderer) {
    const inner = section.itemSectionRenderer.contents || [];
    return { title: "", subtitle: "", items: inner.map(parseItem).filter(Boolean) };
  }
  if (section.musicCardShelfRenderer) {
    const sh = section.musicCardShelfRenderer;
    const titleRuns = runsOf(sh.title);
    const link = titleRuns.find((x) => x.videoId) || titleRuns.find((x) => x.browseId) || {};
    const topResult: any = {
      id: link.videoId || link.browseId || "",
      type: link.videoId ? "song" : link.browseId ? "page" : "unknown",
      title: textOf(sh.title),
      subtitle: textOf(sh.subtitle),
      thumbnail: bestThumb(sh.thumbnail),
    };
    if (link.videoId) topResult.videoId = link.videoId;
    if (link.browseId) topResult.browseId = link.browseId;
    return { title: "", subtitle: "", items: [], topResult };
  }
  return null;
}

export function tabSections(data: any): any[] {
  const contents = data?.contents || {};
  const single = contents.singleColumnBrowseResultsRenderer;
  if (single?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer) {
    return single.tabs[0].tabRenderer.content.sectionListRenderer.contents || [];
  }
  const two = contents.twoColumnBrowseResultsRenderer;
  if (two?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer) {
    return two.tabs[0].tabRenderer.content.sectionListRenderer.contents || [];
  }
  const tabbed = contents.tabbedSearchResultsRenderer;
  if (tabbed?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer) {
    return tabbed.tabs[0].tabRenderer.content.sectionListRenderer.contents || [];
  }
  return [];
}

export function secondarySections(data: any): any[] {
  const two = data?.contents?.twoColumnBrowseResultsRenderer;
  return two?.secondaryContents?.sectionListRenderer?.contents || [];
}

export function parseShelvesFromSections(sections: any[]): Shelf[] {
  const shelves: Shelf[] = [];
  for (const section of sections || []) {
    const shelf = parseShelf(section);
    if (!shelf) continue;
    if ((shelf.items && shelf.items.length) || shelf.title || shelf.topResult) shelves.push(shelf);
  }
  return shelves;
}

export function parseHeader(data: any): Header {
  const header = data?.header || {};
  const imm = header.musicImmersiveHeaderRenderer;
  if (imm) {
    const sub = imm.subscriptionButton?.subscribeButtonRenderer;
    return {
      title: textOf(imm.title),
      subtitle: sub ? textOf(sub.subscriberCountText) + " subscribers" : "",
      thumbnail: bestThumb(imm.thumbnail),
    };
  }
  const sections = tabSections(data);
  for (const section of sections) {
    const h = section.musicResponsiveHeaderRenderer;
    if (h) {
      return {
        title: textOf(h.title),
        subtitle: textOf(h.subtitle),
        description: textOf(h.description),
        secondSubtitle: textOf(h.secondSubtitle),
        thumbnail: bestThumb(h.thumbnail),
      };
    }
  }
  return { title: "", subtitle: "", thumbnail: "" };
}

export function parseSuggestions(data: any): Array<{ text: string; query: string }> {
  const out: Array<{ text: string; query: string }> = [];
  const contents = data?.contents || [];
  const walk = (o: any): void => {
    if (!o || typeof o !== "object") return;
    if (o.searchSuggestionRenderer) {
      const s = o.searchSuggestionRenderer;
      const q = s.navigationEndpoint?.searchEndpoint?.query || textOf(s.suggestion);
      out.push({ text: textOf(s.suggestion), query: q });
      return;
    }
    if (Array.isArray(o)) o.forEach(walk);
    else Object.values(o).forEach(walk);
  };
  walk(contents);
  return out;
}

export function parseMoods(data: any): Array<{ type: string; name: string; browseId: string; params: string }> {
  const sections = tabSections(data);
  const moods: any[] = [];
  for (const section of sections) {
    if (section.gridRenderer) {
      for (const item of section.gridRenderer.items || []) {
        const m = parseItem(item);
        if (m && (m.type === "mood" || m.type === "link")) moods.push(m);
      }
    }
  }
  return moods;
}

export function lyricsBrowseIdOf(data: any): string {
  const scr = data?.contents?.singleColumnMusicWatchNextResultsRenderer;
  const tabs = scr?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  for (const t of tabs) {
    const tr = t.tabRenderer || {};
    const title =
      typeof tr.title === "string" ? tr.title :
      tr.title?.simpleText ? tr.title.simpleText :
      textOf(tr.title);
    if (!/lyric/i.test(title || "")) continue;
    const be = tr.endpoint?.browseEndpoint;
    if (be?.browseId) return be.browseId;
  }
  let found = "";
  const walk = (o: any): void => {
    if (found || !o || typeof o !== "object") return;
    if (typeof o.browseId === "string" && o.browseId.startsWith("MPLYt_")) {
      found = o.browseId; return;
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(data);
  return found;
}

export function parseLyricsPage(data: any): { lyrics: string; source: string } | null {
  const contents = data?.contents || {};
  const lists: any[][] = [];
  if (contents.sectionListRenderer) lists.push(contents.sectionListRenderer.contents || []);
  lists.push(tabSections(data));
  for (const sections of lists) {
    for (const section of sections || []) {
      const sh = section.musicDescriptionShelfRenderer;
      if (!sh) continue;
      const text = textOf(sh.description);
      if (!text) continue;
      if (/^Lyrics not available/i.test(text.trim())) continue;
      return { lyrics: text, source: sh.footer ? textOf(sh.footer) : "" };
    }
  }
  return null;
}

export function parseQueue(data: any): {
  items: QueueItem[];
  current: { videoId: string; playlistId: string } | null;
  autoplay: boolean;
} {
  const scr = data?.contents?.singleColumnMusicWatchNextResultsRenderer;
  const tabs = scr?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  if (!tabs.length) return { items: [], current: null, autoplay: false };
  const content = tabs[0]?.tabRenderer?.content || {};
  const queue = content.musicQueueRenderer || {};
  const panel = queue.content?.playlistPanelRenderer || {};
  const items = (panel.contents || []).map(parseItem).filter(Boolean) as QueueItem[];
  const current = data?.currentVideoEndpoint?.watchEndpoint || {};
  return {
    items,
    current: current.videoId ? { videoId: current.videoId, playlistId: current.playlistId || "" } : null,
    autoplay: !!queue.musicQueueConfig?.autoplay,
  };
}
