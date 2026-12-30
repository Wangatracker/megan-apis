import type { Express, Request, Response } from "express";
import { d1Query, d1Execute } from "./d1-client";

const AUTH_URL = "https://auth.megan.qzz.io";
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "meganadmin2026";

// Daily bonus config
const BONUS_BASE = 10;
const BONUS_STREAK_CAP = 7;
const BONUS_COOLDOWN_MS = 24 * 60 * 60 * 1000;

async function authProfile(uid: string): Promise<any | null> {
  try {
    const r = await fetch(`${AUTH_URL}/auth/profile/me?uid=${encodeURIComponent(uid)}`);
    const d: any = await r.json();
    return d?.user || null;
  } catch { return null; }
}

async function authAdjust(uid: string, delta: number, reason: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const r = await fetch(`${AUTH_URL}/auth/internal/adjust-balance`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": INTERNAL_SECRET },
      body: JSON.stringify({ uid, amount: delta, reason }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const d: any = await r.json();
    if (d?.success !== true) {
      console.error("[authAdjust] non-success:", d);
    }
    return d?.success === true;
  } catch (e: any) {
    console.error("[authAdjust] failed:", e?.message || e, "cause:", e?.cause?.message || e?.cause || "unknown");
    return false;
  }
}

async function logTransaction(uid: string, amount: number, type: string, description: string) {
  try {
    const id = `txn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await d1Execute(
      "INSERT INTO transactions (id, user_id, amount, type, description, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, uid, amount, type, description, Math.floor(Date.now() / 1000)]
    );
  } catch (e) { console.error("logTransaction failed", e); }
}

async function updateShadow(uid: string, balance: number) {
  try {
    await d1Execute(
      "INSERT INTO coin_balances_shadow (uid, balance, updated_at) VALUES (?, ?, ?) ON CONFLICT(uid) DO UPDATE SET balance = excluded.balance, updated_at = excluded.updated_at",
      [uid, balance, Date.now()]
    );
  } catch (e) { console.error("updateShadow failed", e); }
}

async function checkAchievements(uid: string): Promise<any[]> {
  const unlocked: any[] = [];
  try {
    // Gather metrics
    const keysCount = await d1Query(
      "SELECT COUNT(*) as c FROM api_keys WHERE user_id = ?", [uid]
    );
    const reqCount = await d1Query(
      "SELECT COUNT(*) as c FROM api_usage WHERE api_key IN (SELECT key FROM api_keys WHERE user_id = ?)", [uid]
    );
    const transferCount = await d1Query(
      "SELECT COUNT(*) as c FROM transactions WHERE user_id = ? AND type IN ('earn','spend')", [uid]
    );
    const referralCount = await d1Query(
      "SELECT COUNT(*) as c FROM referrals WHERE referrer_uid = ?", [uid]
    );
    const bonusRow = await d1Query(
      "SELECT streak_days FROM daily_bonus_claims WHERE uid = ?", [uid]
    );

    const metrics: Record<string, number> = {
      keys_created: keysCount[0]?.c || 0,
      requests: reqCount[0]?.c || 0,
      transfers: transferCount[0]?.c || 0,
      referrals: referralCount[0]?.c || 0,
      bonus_streak: bonusRow[0]?.streak_days || 0,
    };

    const all = await d1Query("SELECT * FROM achievements");
    const already = await d1Query("SELECT achievement_id FROM user_achievements WHERE uid = ?", [uid]);
    const have = new Set(already.map((r: any) => r.achievement_id));

    for (const a of all) {
      if (have.has(a.id)) continue;
      const val = metrics[a.condition_type] || 0;
      if (val >= a.condition_value) {
        await d1Execute(
          "INSERT OR IGNORE INTO user_achievements (uid, achievement_id, unlocked_at) VALUES (?, ?, ?)",
          [uid, a.id, Date.now()]
        );
        if (a.reward_mgc > 0) {
          await authAdjust(uid, a.reward_mgc, `Achievement: ${a.name}`);
          await logTransaction(uid, a.reward_mgc, "bonus", `Achievement unlocked: ${a.name}`);
        }
        unlocked.push(a);
      }
    }
  } catch (e) { console.error("checkAchievements failed", e); }
  return unlocked;
}

export function registerCoinRoutes(app: Express): void {
  // GET /api/coins/activity
  app.get("/api/coins/activity", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const rows = await d1Query(
        "SELECT id, amount, type, description, created_at FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
        [uid, limit]
      );
      return res.json({ success: true, count: rows.length, transactions: rows });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/coins/referrals
  app.get("/api/coins/referrals", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const rows = await d1Query(
        "SELECT id, referred_uid, days_awarded, created_at FROM referrals WHERE referrer_uid = ? ORDER BY created_at DESC",
        [uid]
      );
      return res.json({ success: true, count: rows.length, referrals: rows });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/coins/daily-bonus/status
  app.get("/api/coins/daily-bonus/status", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const row = (await d1Query(
        "SELECT last_claimed_at, streak_days, total_claimed FROM daily_bonus_claims WHERE uid = ?",
        [uid]
      ))[0] as any;
      const now = Date.now();
      if (!row) {
        return res.json({ success: true, can_claim: true, streak_days: 0, next_claim_at: null, next_amount: BONUS_BASE });
      }
      const nextAt = row.last_claimed_at + BONUS_COOLDOWN_MS;
      const canClaim = now >= nextAt;
      const nextStreak = canClaim && (now - row.last_claimed_at < 48 * 60 * 60 * 1000)
        ? Math.min(row.streak_days + 1, BONUS_STREAK_CAP) : 1;
      return res.json({
        success: true,
        can_claim: canClaim,
        streak_days: row.streak_days,
        next_claim_at: canClaim ? null : nextAt,
        next_amount: BONUS_BASE + (nextStreak - 1),
      });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // POST /api/coins/daily-bonus
  app.post("/api/coins/daily-bonus", async (req: Request, res: Response) => {
    const uid = (req.body?.uid as string) || (req.query.uid as string);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const row = (await d1Query(
        "SELECT last_claimed_at, streak_days, total_claimed FROM daily_bonus_claims WHERE uid = ?",
        [uid]
      ))[0] as any;
      const now = Date.now();
      if (row) {
        const since = now - row.last_claimed_at;
        if (since < BONUS_COOLDOWN_MS) {
          return res.status(429).json({
            success: false,
            error: "Already claimed today",
            next_claim_at: row.last_claimed_at + BONUS_COOLDOWN_MS,
            streak_days: row.streak_days,
          });
        }
      }
      const newStreak = row && (now - row.last_claimed_at < 48 * 60 * 60 * 1000)
        ? Math.min(row.streak_days + 1, BONUS_STREAK_CAP) : 1;
      const amount = BONUS_BASE + (newStreak - 1);

      const ok = await authAdjust(uid, amount, `Daily bonus (day ${newStreak})`);

      // Even if auth credit fails, log the claim + transaction so the user
      // sees it in activity and the balance can be reconciled later.
      await d1Execute(
        "INSERT INTO daily_bonus_claims (uid, last_claimed_at, streak_days, total_claimed) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(uid) DO UPDATE SET last_claimed_at = excluded.last_claimed_at, streak_days = excluded.streak_days, total_claimed = daily_bonus_claims.total_claimed + ?",
        [uid, now, newStreak, amount, amount]
      );
      await logTransaction(
        uid, amount, "bonus",
        ok ? `Daily bonus (day ${newStreak})` : `Daily bonus (day ${newStreak}) — pending sync`
      );

      // Check achievements after bonus (streak unlock)
      const unlocked = await checkAchievements(uid);

      const profile = await authProfile(uid);
      if (profile) await updateShadow(uid, Number(profile.mgc_balance) || 0);

      return res.json({
        success: true,
        amount,
        streak_days: newStreak,
        new_balance: profile?.mgc_balance ?? null,
        balance_applied: ok,
        pending_sync: !ok,
        unlocked_achievements: unlocked,
        message: ok ? undefined : "Bonus logged; balance will sync shortly",
      });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/coins/achievements
  app.get("/api/coins/achievements", async (req: Request, res: Response) => {
    const uid = req.query.uid as string;
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const all = await d1Query("SELECT * FROM achievements ORDER BY reward_mgc ASC");
      const mine = await d1Query("SELECT achievement_id, unlocked_at FROM user_achievements WHERE uid = ?", [uid]);
      const map = new Map<string, number>();
      for (const m of mine as any[]) map.set(m.achievement_id, m.unlocked_at);
      const list = all.map((a: any) => ({
        ...a,
        unlocked: map.has(a.id),
        unlocked_at: map.get(a.id) || null,
      }));
      return res.json({ success: true, achievements: list, unlocked_count: mine.length, total: all.length });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // POST /api/coins/achievements/check
  app.post("/api/coins/achievements/check", async (req: Request, res: Response) => {
    const uid = (req.body?.uid as string) || (req.query.uid as string);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const unlocked = await checkAchievements(uid);
      return res.json({ success: true, unlocked });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // GET /api/coins/leaderboard  (also alias at /api/leaderboard)
  const leaderboardHandler = async (req: Request, res: Response) => {
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);
    try {
      const rows = await d1Query(
        "SELECT uid, balance FROM coin_balances_shadow ORDER BY balance DESC LIMIT ?",
        [limit]
      );
      return res.json({ success: true, count: rows.length, leaderboard: rows });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  };
  app.get("/api/coins/leaderboard", leaderboardHandler);
  app.get("/api/leaderboard", leaderboardHandler);

  // POST /api/coins/transfer
  app.post("/api/coins/transfer", async (req: Request, res: Response) => {
    const { fromUid, toUsername, amount, message } = req.body || {};
    if (!fromUid || !toUsername || !amount) {
      return res.status(400).json({ success: false, error: "fromUid, toUsername, amount required" });
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ success: false, error: "amount must be positive" });
    }
    try {
      const r = await fetch(`${AUTH_URL}/auth/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromUid, toUsername, amount: amt, message }),
      });
      const d: any = await r.json();
      if (!d?.success) {
        return res.status(r.status || 400).json({ success: false, error: d?.error || "Transfer failed" });
      }
      // Log sender side
      await logTransaction(fromUid, -amt, "spend", message || `Transfer to @${toUsername}`);
      // Try to find receiver uid (best effort)
      try {
        const rec = await d1Query("SELECT uid FROM user_achievements WHERE uid != ? LIMIT 1", [fromUid]);
        // We don't know receiver uid reliably here — log with username as ref_id in description
        if (rec) { /* noop */ }
      } catch {}
      // Update shadow balances (best effort)
      const senderProfile = await authProfile(fromUid);
      if (senderProfile) await updateShadow(fromUid, Number(senderProfile.mgc_balance) || 0);

      // Check achievements for sender (transfer count)
      await checkAchievements(fromUid);

      return res.json({ success: true, ...d });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  // Sync a user's balance to shadow (called by UI after balance changes)
  app.post("/api/coins/shadow/sync", async (req: Request, res: Response) => {
    const uid = (req.body?.uid as string) || (req.query.uid as string);
    if (!uid) return res.status(400).json({ success: false, error: "uid required" });
    try {
      const profile = await authProfile(uid);
      if (!profile) return res.status(404).json({ success: false, error: "profile not found" });
      await updateShadow(uid, Number(profile.mgc_balance) || 0);
      return res.json({ success: true, balance: profile.mgc_balance });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });

  console.log("✅ Coin Routes Registered:");
  console.log("  GET  /api/coins/activity");
  console.log("  GET  /api/coins/referrals");
  console.log("  GET  /api/coins/daily-bonus/status");
  console.log("  POST /api/coins/daily-bonus");
  console.log("  GET  /api/coins/achievements");
  console.log("  POST /api/coins/achievements/check");
  console.log("  GET  /api/coins/leaderboard  (+ /api/leaderboard alias)");
  console.log("  POST /api/coins/transfer");
  console.log("  POST /api/coins/shadow/sync");
}
