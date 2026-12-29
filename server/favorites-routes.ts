import type { Express, Request, Response } from "express";
import { d1Query, d1Execute } from "./d1-client";

const ALLOWED_KINDS = new Set(["music", "movie", "api", "endpoint", "hub", "other"]);

export function registerFavoritesRoutes(app: Express): void {
  // GET /api/favorites?uid=&kind=
  app.get("/api/favorites", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const kind = req.query.kind as string;
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      let sql = "SELECT id, kind, ref_id, title, meta, created_at FROM favorites WHERE uid = ?";
      const params: any[] = [uid];
      if (kind) { sql += " AND kind = ?"; params.push(kind); }
      sql += " ORDER BY created_at DESC LIMIT 200";
      const rows = await d1Query(sql, params);
      const list = rows.map((r: any) => ({
        ...r,
        meta: r.meta ? (() => { try { return JSON.parse(r.meta); } catch { return null; } })() : null,
      }));
      return res.json({ success: true, count: list.length, favorites: list });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/favorites/check?uid=&kind=&ref_id=
  app.get("/api/favorites/check", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const kind = req.query.kind as string;
    const ref_id = req.query.ref_id as string;
    if (!uid || !kind || !ref_id) {
      return res.status(400).json({ success: false, error: "uid, kind, ref_id required" });
    }
    try {
      const rows = await d1Query(
        "SELECT id FROM favorites WHERE uid = ? AND kind = ? AND ref_id = ?",
        [uid, kind, ref_id]
      );
      return res.json({ success: true, favorited: rows.length > 0, id: rows[0]?.id || null });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // POST /api/favorites  { uid, kind, ref_id, title?, meta? }
  app.post("/api/favorites", async (req: Request, res: Response) => {
    const { uid, kind, ref_id, title, meta } = req.body || {};
    if (!uid || !kind || !ref_id) {
      return res.status(400).json({ success: false, error: "uid, kind, ref_id required" });
    }
    if (!ALLOWED_KINDS.has(kind)) {
      return res.status(400).json({ success: false, error: `kind must be one of: ${[...ALLOWED_KINDS].join(", ")}` });
    }
    try {
      await d1Execute(
        "INSERT OR IGNORE INTO favorites (uid, kind, ref_id, title, meta, created_at) VALUES (?, ?, ?, ?, ?, unixepoch())",
        [uid, kind, ref_id, title || null, meta ? JSON.stringify(meta) : null]
      );
      const rows = await d1Query(
        "SELECT id, kind, ref_id, title, meta, created_at FROM favorites WHERE uid = ? AND kind = ? AND ref_id = ?",
        [uid, kind, ref_id]
      );
      return res.json({ success: true, favorite: rows[0] || null });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // DELETE /api/favorites/:id?uid=  (or by kind+ref_id via query)
  app.delete("/api/favorites/:id", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const id = String(req.params.id);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      await d1Execute("DELETE FROM favorites WHERE id = ? AND uid = ?", [parseInt(id), uid]);
      return res.json({ success: true, deleted: id });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // DELETE /api/favorites?uid=&kind=&ref_id=
  app.delete("/api/favorites", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const kind = req.query.kind as string;
    const ref_id = req.query.ref_id as string;
    if (!uid || !kind || !ref_id) {
      return res.status(400).json({ success: false, error: "uid, kind, ref_id required" });
    }
    try {
      await d1Execute("DELETE FROM favorites WHERE uid = ? AND kind = ? AND ref_id = ?", [uid, kind, ref_id]);
      return res.json({ success: true, removed: true });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  console.log("✅ Favorites Routes Registered:");
  console.log("  GET    /api/favorites");
  console.log("  GET    /api/favorites/check");
  console.log("  POST   /api/favorites");
  console.log("  DELETE /api/favorites/:id");
  console.log("  DELETE /api/favorites?uid=&kind=&ref_id=");
}
