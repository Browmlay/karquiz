import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabaseConfigured = Boolean(url && anonKey);

export const supabase = createClient(url ?? "http://localhost", anonKey ?? "missing-key", {
  auth: { persistSession: true, autoRefreshToken: true },
  realtime: { params: { eventsPerSecond: 10 } },
});

let sessionPromise: Promise<string> | null = null;

/**
 * Returns the current user's id, creating an anonymous Supabase session on first use.
 * No email, no password, no account: the session lives in the browser's local storage,
 * so a refresh keeps the same player identity.
 */
export function ensureSession(): Promise<string> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user) return data.session.user.id;
      const { data: anon, error } = await supabase.auth.signInAnonymously();
      if (error || !anon.user) {
        throw new Error(
          error?.message?.includes("Anonymous")
            ? "Anonymous sign-ins are disabled in Supabase (Authentication > Providers)."
            : error?.message ?? "Could not start a session."
        );
      }
      return anon.user.id;
    })().catch((e) => {
      sessionPromise = null; // allow retry
      throw e;
    });
  }
  return sessionPromise;
}
