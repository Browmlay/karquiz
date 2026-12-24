import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import { ensureSession, supabase } from "./supabase";
import type { Answer, Participant, Room, Song } from "./types";

export type RoomLoad =
  | { phase: "loading" }
  | { phase: "not-member" } // room exists / unknown, but this browser has not joined: show join form
  | { phase: "error"; message: string }
  | { phase: "ready" };

function upsertBy<T>(list: T[], item: T, same: (a: T) => boolean): T[] {
  const i = list.findIndex(same);
  if (i === -1) return [...list, item];
  const copy = list.slice();
  copy[i] = item;
  return copy;
}

/**
 * Loads a room by code and keeps rooms/participants/songs/answers in sync via Supabase Realtime.
 * Also re-fetches when the tab becomes visible again (phones sleep and drop websockets).
 */
export function useRoom(code: string) {
  const [load, setLoad] = useState<RoomLoad>({ phase: "loading" });
  const [userId, setUserId] = useState<string | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [songs, setSongs] = useState<Song[]>([]);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [kicked, setKicked] = useState(false);
  const [connected, setConnected] = useState(true);
  const roomIdRef = useRef<string | null>(null);

  const fetchAll = useCallback(async (roomId: string) => {
    const [p, s, a] = await Promise.all([
      supabase.from("participants").select("*").eq("room_id", roomId).order("joined_at"),
      supabase.from("songs").select("*").eq("room_id", roomId).order("created_at"),
      supabase.from("answers").select("*").eq("room_id", roomId).order("created_at"),
    ]);
    if (p.data) setParticipants(p.data as Participant[]);
    if (s.data) setSongs(s.data as Song[]);
    if (a.data) setAnswers(a.data as Answer[]);
    const r = await supabase.from("rooms").select("*").eq("id", roomId).maybeSingle();
    if (r.data) setRoom(r.data as Room);
  }, []);

  /** (Re)load the room by code. Call after joining. */
  const reload = useCallback(async () => {
    try {
      const uid = await ensureSession();
      setUserId(uid);
      const { data, error } = await supabase
        .from("rooms")
        .select("*")
        .eq("code", code.toUpperCase())
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        setLoad({ phase: "not-member" });
        return;
      }
      const r = data as Room;
      roomIdRef.current = r.id;
      setRoom(r);
      await fetchAll(r.id);
      setLoad({ phase: "ready" });
    } catch (e) {
      setLoad({ phase: "error", message: e instanceof Error ? e.message : "Could not load the room." });
    }
  }, [code, fetchAll]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Realtime subscription
  const roomId = room?.id;
  useEffect(() => {
    if (!roomId) return;

    const channel = supabase
      .channel(`room:${roomId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "rooms", filter: `id=eq.${roomId}` },
        (payload: RealtimePostgresChangesPayload<Room>) => {
          if (payload.eventType === "DELETE") {
            setLoad({ phase: "error", message: "This room was closed or expired." });
          } else {
            setRoom(payload.new as Room);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "participants", filter: `room_id=eq.${roomId}` },
        (payload: RealtimePostgresChangesPayload<Participant>) => {
          if (payload.eventType === "DELETE") {
            const old = payload.old as Partial<Participant>;
            setParticipants((l) => l.filter((x) => x.user_id !== old.user_id));
          } else {
            const n = payload.new as Participant;
            setParticipants((l) => upsertBy(l, n, (x) => x.user_id === n.user_id));
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "songs", filter: `room_id=eq.${roomId}` },
        (payload: RealtimePostgresChangesPayload<Song>) => {
          if (payload.eventType === "DELETE") {
            const old = payload.old as Partial<Song>;
            setSongs((l) => l.filter((x) => x.id !== old.id));
          } else {
            const n = payload.new as Song;
            setSongs((l) => upsertBy(l, n, (x) => x.id === n.id));
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "answers", filter: `room_id=eq.${roomId}` },
        (payload: RealtimePostgresChangesPayload<Answer>) => {
          if (payload.eventType === "DELETE") {
            const old = payload.old as Partial<Answer>;
            setAnswers((l) => l.filter((x) => x.id !== old.id));
          } else {
            const n = payload.new as Answer;
            setAnswers((l) => upsertBy(l, n, (x) => x.id === n.id));
          }
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          setConnected(true);
          void fetchAll(roomId); // catch anything missed while (re)connecting
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setConnected(false);
        }
      });

    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchAll(roomId);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [roomId, fetchAll]);

  // Detect removal by the host
  const me = participants.find((p) => p.user_id === userId) ?? null;
  const loaded = load.phase === "ready";
  useEffect(() => {
    if (loaded && userId && participants.length > 0 && !me) setKicked(true);
    if (me) setKicked(false);
  }, [loaded, userId, participants.length, me]);

  return {
    load,
    userId,
    room,
    participants,
    songs,
    answers,
    me,
    isHost: Boolean(room && userId && room.host_id === userId),
    kicked,
    connected,
    reload,
  };
}
