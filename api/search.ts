// Vercel serverless function: GET /api/search?q=...
//
// Searches YouTube (Data API v3) for embeddable music videos and returns a trimmed list.
// - The YouTube API key stays on the server.
// - Callers must send a valid Supabase session token (Authorization: Bearer ...), which every
//   player gets automatically when joining a room. This stops strangers burning your daily quota.
// - Cost per search: 100 units (search.list) + 1 unit (videos.list) of the 10,000 free units/day.

import type { VercelRequest, VercelResponse } from "@vercel/node";

const MAX_DURATION_S = 15 * 60; // ignore mixes / long videos
const MIN_DURATION_S = 30;

// ---- helpers (exported for tests) -------------------------------------------------

export function parseIsoDuration(iso: string | undefined): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? "");
  if (!m) return 0;
  const [, d, h, min, s] = m.map((x) => (x ? parseInt(x, 10) : 0));
  return (d * 86400 + h * 3600 + min * 60 + s) * 1000;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// ---- Supabase session check (cached 5 min) -----------------------------------------

const verified = new Map<string, number>();

async function isValidSession(authHeader: string | undefined): Promise<boolean> {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const anon = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error("Supabase is not configured on the server.");

  const now = Date.now();
  const hit = verified.get(authHeader);
  if (hit && hit > now) return true;

  const r = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: authHeader } });
  if (!r.ok) return false;
  verified.set(authHeader, now + 5 * 60 * 1000);
  if (verified.size > 500) verified.clear();
  return true;
}

// ---- YouTube types -----------------------------------------------------------------

interface SearchItem {
  id?: { videoId?: string };
  snippet?: { title?: string; channelTitle?: string; liveBroadcastContent?: string };
}
interface VideoItem {
  id: string;
  snippet?: {
    title?: string;
    channelTitle?: string;
    liveBroadcastContent?: string;
    thumbnails?: Record<string, { url: string }>;
  };
  contentDetails?: { duration?: string };
  status?: { embeddable?: boolean; privacyStatus?: string };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    if (!(await isValidSession(req.headers.authorization))) {
      res.status(401).json({ error: "Please reload the page and try again." });
      return;
    }

    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) {
      res.status(500).json({ error: "YOUTUBE_API_KEY is not configured on the server." });
      return;
    }

    const q = String(req.query.q ?? "").trim().slice(0, 100);
    if (q.length < 2) {
      res.status(200).json({ songs: [] });
      return;
    }

    // 1) search (100 quota units)
    const searchUrl =
      "https://www.googleapis.com/youtube/v3/search?" +
      new URLSearchParams({
        part: "snippet",
        type: "video",
        videoEmbeddable: "true",
        videoCategoryId: "10", // Music
        maxResults: "12",
        q,
        key: apiKey,
      });
    const s = await fetch(searchUrl);
    const sBody = (await s.json().catch(() => null)) as {
      items?: SearchItem[];
      error?: { message?: string; errors?: { reason?: string }[] };
    } | null;

    if (!s.ok || !sBody) {
      const reason = sBody?.error?.errors?.[0]?.reason;
      console.error("YouTube search error", s.status, reason, sBody?.error?.message);
      if (reason === "quotaExceeded" || reason === "rateLimitExceeded") {
        res.status(429).json({
          error: "Today's free YouTube search limit has been reached. It resets at midnight Pacific time (9:00 in France).",
        });
      } else if (reason === "keyInvalid" || reason === "API_KEY_INVALID") {
        res.status(500).json({ error: "The YouTube API key is invalid." });
      } else {
        res.status(502).json({ error: `YouTube search failed (${s.status}).` });
      }
      return;
    }

    const ids = (sBody.items ?? []).map((i) => i.id?.videoId).filter((x): x is string => Boolean(x));
    if (ids.length === 0) {
      res.status(200).json({ songs: [] });
      return;
    }

    // 2) details: duration + embeddable flag (1 quota unit)
    const vUrl =
      "https://www.googleapis.com/youtube/v3/videos?" +
      new URLSearchParams({ part: "snippet,contentDetails,status", id: ids.join(","), key: apiKey });
    const v = await fetch(vUrl);
    if (!v.ok) {
      console.error("YouTube videos error", v.status);
      res.status(502).json({ error: `YouTube lookup failed (${v.status}).` });
      return;
    }
    const vBody = (await v.json()) as { items?: VideoItem[] };
    const byId = new Map((vBody.items ?? []).map((i) => [i.id, i]));

    const songs = ids
      .map((id) => byId.get(id))
      .filter((i): i is VideoItem => Boolean(i))
      .filter((i) => i.status?.embeddable !== false && i.status?.privacyStatus !== "private")
      .filter((i) => (i.snippet?.liveBroadcastContent ?? "none") === "none")
      .map((i) => {
        const t = i.snippet?.thumbnails ?? {};
        return {
          videoId: i.id,
          title: decodeEntities(i.snippet?.title ?? "Untitled"),
          channel: decodeEntities(i.snippet?.channelTitle ?? ""),
          durationMs: parseIsoDuration(i.contentDetails?.duration),
          thumbnailUrl: (t.medium ?? t.high ?? t.default)?.url ?? "",
        };
      })
      .filter((x) => x.durationMs >= MIN_DURATION_S * 1000 && x.durationMs <= MAX_DURATION_S * 1000);

    res.setHeader("Cache-Control", "private, max-age=300");
    res.status(200).json({ songs });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : "Server error" });
  }
}
