import { supabase } from "./supabase";
import type { SearchSong } from "./types";

/** Search YouTube through our serverless proxy (/api/search). Needs the player's Supabase session. */
export async function searchSongs(term: string, signal?: AbortSignal): Promise<SearchSong[]> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Not signed in yet. Please reload the page.");

  let res: Response;
  try {
    res = await fetch(`/api/search?q=${encodeURIComponent(term)}`, {
      signal,
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new Error("Network error: could not reach the search service.");
  }

  if (res.status === 404) {
    throw new Error("Search API not found. Run the app with `vercel dev` (not plain `vite`) or deploy to Vercel.");
  }

  const body = (await res.json().catch(() => null)) as { songs?: SearchSong[]; error?: string } | null;
  if (!res.ok || !body) {
    throw new Error(body?.error ?? `Search failed (${res.status}).`);
  }
  return body.songs ?? [];
}
