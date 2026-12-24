import { useCallback, useEffect, useRef, useState } from "react";
import { setPlaylist, setSongPlaylistItem } from "./actions";
import { errMsg } from "./format";
import type { Room, Song } from "./types";
import {
  addToPlaylist,
  createPlaylist,
  googleConfigured,
  listMyPlaylists,
  preloadGoogle,
  removeFromPlaylist,
  requestToken,
  revokeToken,
  YtApiError,
  type YtPlaylist,
  type YtToken,
} from "./youtube";

const STORE_KEY = "btp.yt";

function loadStored(): YtToken | null {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const t = JSON.parse(raw) as YtToken;
    return t.expiresAt > Date.now() + 60_000 ? t : null;
  } catch {
    return null;
  }
}

function store(t: YtToken | null) {
  try {
    if (t) sessionStorage.setItem(STORE_KEY, JSON.stringify(t));
    else sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Host-only. Handles the host's Google sign-in and keeps the host's YouTube playlist in sync with the
 * room's song pool: every song somebody adds is copied into the playlist (by the host's browser, with the
 * host's token), and removed again when it leaves the pool.
 */
export function useYouTubeHost(room: Room | null, songs: Song[], enabled: boolean) {
  const [token, setToken] = useState<YtToken | null>(() => loadStored());
  const [playlists, setPlaylists] = useState<YtPlaylist[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotaHit, setQuotaHit] = useState(false);
  const [failed, setFailed] = useState<Set<string>>(new Set());

  const inflight = useRef(new Set<string>());
  const done = useRef(new Set<string>());
  const prevItems = useRef(new Map<string, string>());

  const connected = Boolean(token);
  const accessToken = token?.accessToken ?? null;

  // Warm up the Google script so the sign-in popup opens inside the click.
  useEffect(() => {
    if (enabled && googleConfigured) void preloadGoogle().catch(() => undefined);
  }, [enabled]);

  // Forget the token when it expires.
  useEffect(() => {
    if (!token) return;
    const ms = token.expiresAt - Date.now() - 30_000;
    const t = window.setTimeout(() => {
      setToken(null);
      store(null);
    }, Math.max(ms, 0));
    return () => window.clearTimeout(t);
  }, [token]);

  const dropToken = useCallback(() => {
    setToken(null);
    store(null);
  }, []);

  // Load the host's playlists once connected.
  useEffect(() => {
    if (!enabled || !accessToken) return;
    let cancelled = false;
    listMyPlaylists(accessToken)
      .then((l) => !cancelled && setPlaylists(l))
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof YtApiError && e.status === 401) dropToken();
        else setError(errMsg(e));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, accessToken, dropToken]);

  const connect = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const t = await requestToken("");
      setToken(t);
      store(t);
      setQuotaHit(false);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    if (accessToken) revokeToken(accessToken);
    dropToken();
    setPlaylists([]);
  }, [accessToken, dropToken]);

  const choosePlaylist = useCallback(
    async (id: string | null) => {
      if (!room) return;
      setError(null);
      const title = id ? playlists.find((p) => p.id === id)?.title ?? null : null;
      try {
        await setPlaylist(room.id, id, title);
        setFailed(new Set());
      } catch (e) {
        setError(errMsg(e));
      }
    },
    [room, playlists]
  );

  const createNewPlaylist = useCallback(async () => {
    if (!room || !accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const p = await createPlaylist(accessToken, `BlindTest Party ${room.code}`);
      setPlaylists((l) => [p, ...l]);
      await setPlaylist(room.id, p.id, p.title);
      setFailed(new Set());
    } catch (e) {
      if (e instanceof YtApiError && e.status === 401) dropToken();
      setError(e instanceof YtApiError && e.isQuota ? "YouTube's daily limit is reached; try again tomorrow." : errMsg(e));
    } finally {
      setBusy(false);
    }
  }, [room, accessToken, dropToken]);

  const retryFailed = useCallback(() => {
    setFailed(new Set());
    setQuotaHit(false);
  }, []);

  // ------------------------------------------------------------ copy new songs into the playlist
  const playlistId = room?.playlist_id ?? null;
  useEffect(() => {
    if (!enabled || !playlistId || !accessToken || quotaHit) return;
    const todo = songs.filter(
      (s) => !s.playlist_item_id && !failed.has(s.id) && !inflight.current.has(s.id) && !done.current.has(s.id)
    );
    if (todo.length === 0) return;

    void (async () => {
      for (const s of todo) {
        if (inflight.current.has(s.id) || done.current.has(s.id)) continue;
        inflight.current.add(s.id);
        try {
          const itemId = await addToPlaylist(accessToken, playlistId, s.video_id);
          done.current.add(s.id);
          prevItems.current.set(s.id, itemId);
          await setSongPlaylistItem(s.id, itemId).catch((e) => console.error("Could not save playlist item id", e));
        } catch (e) {
          if (e instanceof YtApiError && e.status === 401) {
            dropToken();
            break;
          }
          if (e instanceof YtApiError && e.isQuota) {
            setQuotaHit(true);
            setError("YouTube's daily limit is reached. Songs stay in the game but are no longer copied to the playlist today.");
            break;
          }
          console.error("Playlist insert failed", e);
          setFailed((prev) => new Set(prev).add(s.id));
        } finally {
          inflight.current.delete(s.id);
        }
      }
    })();
  }, [songs, enabled, playlistId, accessToken, failed, quotaHit, dropToken]);

  // ------------------------------------------------------------ remove songs that left the pool
  useEffect(() => {
    const current = new Map<string, string>();
    for (const s of songs) if (s.playlist_item_id) current.set(s.id, s.playlist_item_id);
    const ids = new Set(songs.map((s) => s.id));

    if (enabled && accessToken) {
      for (const [songId, itemId] of prevItems.current) {
        if (!ids.has(songId)) {
          prevItems.current.delete(songId);
          removeFromPlaylist(accessToken, itemId).catch((e) => console.error("Playlist delete failed", e));
        }
      }
    }
    for (const [songId, itemId] of current) prevItems.current.set(songId, itemId);
  }, [songs, enabled, accessToken]);

  return {
    configured: googleConfigured,
    connected,
    connect,
    disconnect,
    playlists,
    choosePlaylist,
    createNewPlaylist,
    retryFailed,
    busy,
    error,
    syncedCount: songs.filter((s) => s.playlist_item_id).length,
    pendingCount: songs.filter((s) => !s.playlist_item_id && !failed.has(s.id)).length,
    failedCount: songs.filter((s) => !s.playlist_item_id && failed.has(s.id)).length,
  };
}

export type YouTubeHost = ReturnType<typeof useYouTubeHost>;
