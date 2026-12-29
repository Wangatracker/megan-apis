import type { Express, Request, Response } from "express";
import { d1Query } from "./d1-client";

export function registerHistoryRoutes(app: Express): void {
  // GET /api/history/key/:key?uid=&limit=50
  app.get("/api/history/key/:key", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const key = String(req.params.key);
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const owner = await d1Query(
        "SELECT key FROM api_keys WHERE key = ? AND user_id = ?", [key, uid]
      );
      if (owner.length === 0) return res.status(403).json({ success: false, error: "Not your key" });
      const rows = await d1Query(
        "SELECT endpoint, method, status_code, response_time_ms, created_at FROM api_usage WHERE api_key = ? ORDER BY created_at DESC LIMIT ?",
        [key, limit]
      );
      return res.json({ success: true, count: rows.length, requests: rows });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/history/user?uid=&limit=50
  app.get("/api/history/user", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const rows = await d1Query(
        `SELECT u.endpoint, u.method, u.status_code, u.response_time_ms, u.created_at, u.api_key
         FROM api_usage u
         WHERE u.api_key IN (SELECT key FROM api_keys WHERE user_id = ?)
         ORDER BY u.created_at DESC LIMIT ?`,
        [uid, limit]
      );
      return res.json({ success: true, count: rows.length, requests: rows });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/history/user/stats?uid=
  app.get("/api/history/user/stats", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const total = await d1Query(
        "SELECT COUNT(*) as c FROM api_usage WHERE api_key IN (SELECT key FROM api_keys WHERE user_id = ?)", [uid]
      );
      const success = await d1Query(
        "SELECT COUNT(*) as c FROM api_usage WHERE api_key IN (SELECT key FROM api_keys WHERE user_id = ?) AND status_code < 400", [uid]
      );
      const avg = await d1Query(
        "SELECT AVG(response_time_ms) as a FROM api_usage WHERE api_key IN (SELECT key FROM api_keys WHERE user_id = ?)", [uid]
      );
      const top = await d1Query(
        `SELECT endpoint, COUNT(*) as count, AVG(response_time_ms) as avg_ms
         FROM api_usage WHERE api_key IN (SELECT key FROM api_keys WHERE user_id = ?)
         GROUP BY endpoint ORDER BY count DESC LIMIT 5`, [uid]
      );
      const t = total[0]?.c || 0;
      return res.json({
        success: true,
        stats: {
          total_requests: t,
          success_requests: success[0]?.c || 0,
          success_rate: t > 0 ? Math.round(((success[0]?.c || 0) / t) * 1000) / 10 : 100,
          avg_response_ms: Math.round(avg[0]?.a || 0),
        },
        top_endpoints: top,
      });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/history/key/:key/stats?uid=
  app.get("/api/history/key/:key/stats", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const key = String(req.params.key);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const owner = await d1Query(
        "SELECT key FROM api_keys WHERE key = ? AND user_id = ?", [key, uid]
      );
      if (owner.length === 0) return res.status(403).json({ success: false, error: "Not your key" });
      const total = await d1Query("SELECT COUNT(*) as c FROM api_usage WHERE api_key = ?", [key]);
      const success = await d1Query("SELECT COUNT(*) as c FROM api_usage WHERE api_key = ? AND status_code < 400", [key]);
      const avg = await d1Query("SELECT AVG(response_time_ms) as a FROM api_usage WHERE api_key = ?", [key]);
      const t = total[0]?.c || 0;
      return res.json({
        success: true,
        stats: {
          total_requests: t,
          success_requests: success[0]?.c || 0,
          success_rate: t > 0 ? Math.round(((success[0]?.c || 0) / t) * 1000) / 10 : 100,
          avg_response_ms: Math.round(avg[0]?.a || 0),
        },
      });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  console.log("✅ History Routes Registered:");
  console.log("  GET /api/history/key/:key");
  console.log("  GET /api/history/key/:key/stats");
  console.log("  GET /api/history/user");
  console.log("  GET /api/history/user/stats");
}
