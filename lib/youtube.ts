// Host-side YouTube helpers: Google sign-in (Google Identity Services, token model)
// and the few YouTube Data API calls needed to copy songs into the host's playlist.
// No client secret and no refresh token: the access token lives only in the host's browser.

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
export const googleConfigured = Boolean(CLIENT_ID);

const SCOPE = "https://www.googleapis.com/auth/youtube";
const API = "https://www.googleapis.com/youtube/v3";

export interface YtToken {
  accessToken: string;
  expiresAt: number;
}

export interface YtPlaylist {
  id: string;
  title: string;
}

export class YtApiError extends Error {
  status: number;
  reason?: string;
  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
  get isQuota() {
    return this.reason === "quotaExceeded" || this.reason === "rateLimitExceeded" || this.reason === "dailyLimitExceeded";
  }
}

// ---------------------------------------------------------------- Google sign-in

let gisLoaded = false;
let gisPromise: Promise<void> | null = null;

/** Load the Google sign-in script early so the popup opens instantly on click (browsers block late popups). */
export function preloadGoogle(): Promise<void> {
  if (gisLoaded) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = () => {
        gisLoaded = true;
        resolve();
      };
      s.onerror = () => {
        gisPromise = null;
        reject(new Error("Could not load Google sign-in (blocked by an extension or offline?)."));
      };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

export function requestToken(prompt: "" | "consent" | "select_account" = ""): Promise<YtToken> {
  if (!CLIENT_ID) return Promise.reject(new Error("VITE_GOOGLE_CLIENT_ID is not set."));

  const run = () =>
    new Promise<YtToken>((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID,
        scope: SCOPE,
        prompt,
        callback: (r) => {
          if (r.error || !r.access_token) {
            reject(new Error(r.error_description || r.error || "Google sign-in failed."));
            return;
          }
          resolve({
            accessToken: r.access_token,
            expiresAt: Date.now() + (Number(r.expires_in) || 3600) * 1000,
          });
        },
        error_callback: (e) =>
          reject(new Error(e.type === "popup_closed" ? "The Google sign-in window was closed." : e.message || "Google sign-in failed.")),
      });
      client.requestAccessToken();
    });

  // When the script is already loaded the popup opens synchronously inside the click handler.
  return gisLoaded ? run() : preloadGoogle().then(run);
}

export function revokeToken(token: string): void {
  try {
    if (gisLoaded) google.accounts.oauth2.revoke(token, () => undefined);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- Data API

async function call<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as {
    error?: { message?: string; errors?: { reason?: string }[] };
  } | null;
  if (!res.ok) {
    throw new YtApiError(
      body?.error?.message ?? `YouTube error ${res.status}`,
      res.status,
      body?.error?.errors?.[0]?.reason
    );
  }
  return body as T;
}

export async function listMyPlaylists(token: string): Promise<YtPlaylist[]> {
  const r = await call<{ items?: { id: string; snippet: { title: string } }[] }>(
    token,
    "playlists?part=snippet&mine=true&maxResults=50"
  );
  return (r.items ?? []).map((i) => ({ id: i.id, title: i.snippet.title }));
}

export async function createPlaylist(token: string, title: string): Promise<YtPlaylist> {
  const r = await call<{ id: string; snippet: { title: string } }>(token, "playlists?part=snippet,status", {
    method: "POST",
    body: JSON.stringify({
      snippet: { title, description: "Created by BlindTest Party" },
      status: { privacyStatus: "private" },
    }),
  });
  return { id: r.id, title: r.snippet.title };
}

/** Returns the playlist item id (needed to remove the song later). */
export async function addToPlaylist(token: string, playlistId: string, videoId: string): Promise<string> {
  const r = await call<{ id: string }>(token, "playlistItems?part=snippet", {
    method: "POST",
    body: JSON.stringify({
      snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } },
    }),
  });
  return r.id;
}

export async function removeFromPlaylist(token: string, itemId: string): Promise<void> {
  await call<void>(token, `playlistItems?id=${encodeURIComponent(itemId)}`, { method: "DELETE" });
}
