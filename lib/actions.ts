import { supabase } from "./supabase";
import { shuffle } from "./format";
import type { Room, SearchSong, Song } from "./types";

function fail(error: { message: string; code?: string } | null): void {
  if (error) {
    const err = new Error(error.message) as Error & { code?: string };
    err.code = error.code;
    throw err;
  }
}

// ---------------------------------------------------------------- rooms

export async function createRoom(nickname: string): Promise<string> {
  const { data, error } = await supabase.rpc("create_room", { p_nickname: nickname });
  fail(error);
  const row = Array.isArray(data) ? data[0] : data;
  return (row as { code: string }).code;
}

export async function joinRoom(code: string, nickname: string): Promise<void> {
  const { error } = await supabase.rpc("join_room", { p_code: code, p_nickname: nickname });
  fail(error);
}

export async function roomExists(code: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("find_room", { p_code: code });
  fail(error);
  return Array.isArray(data) && data.length > 0;
}

export async function touchRoom(roomId: string): Promise<void> {
  await supabase.rpc("touch_room", { p_room: roomId });
}

// ---------------------------------------------------------------- songs

export async function addSong(roomId: string, userId: string, s: SearchSong): Promise<void> {
  const { error } = await supabase.from("songs").insert({
    room_id: roomId,
    video_id: s.videoId,
    title: s.title,
    channel: s.channel,
    thumbnail_url: s.thumbnailUrl,
    duration_ms: s.durationMs,
    submitted_by: userId,
  });
  if (error) {
    if (error.code === "23505") throw new Error("That song is already in the pool.");
    fail(error);
  }
}

export async function removeSong(songId: string): Promise<void> {
  const { error } = await supabase.from("songs").delete().eq("id", songId);
  fail(error);
}

export async function markSongUnavailable(songId: string): Promise<void> {
  const { error } = await supabase.from("songs").update({ playable: false }).eq("id", songId);
  fail(error);
}

/** Host only: remember which item of the YouTube playlist holds this song. */
export async function setSongPlaylistItem(songId: string, itemId: string): Promise<void> {
  const { error } = await supabase.from("songs").update({ playlist_item_id: itemId }).eq("id", songId);
  fail(error);
}

export async function kickParticipant(roomId: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from("participants")
    .delete()
    .eq("room_id", roomId)
    .eq("user_id", userId);
  fail(error);
}

// ---------------------------------------------------------------- game control (host only; enforced by RLS)

async function updateRoom(roomId: string, patch: Partial<Room>): Promise<void> {
  const { error } = await supabase.from("rooms").update(patch).eq("id", roomId);
  fail(error);
}

/** Shuffle all playable songs and start with the first one. */
export async function startGame(room: Room, songs: Song[]): Promise<void> {
  const playable = songs.filter((s) => s.playable);
  if (playable.length === 0) throw new Error("No playable songs in the pool.");
  const queue = shuffle(playable.map((s) => s.id));
  await updateRoom(room.id, {
    status: "playing",
    queue,
    queue_index: 0,
    current_song_id: queue[0],
    play_state: "playing",
    play_nonce: room.play_nonce + 1,
  });
}

export async function nextSong(room: Room): Promise<void> {
  const next = room.queue_index + 1;
  if (next >= room.queue.length) {
    await updateRoom(room.id, { status: "ended", play_state: "paused" });
    return;
  }
  await updateRoom(room.id, {
    status: "playing",
    queue_index: next,
    current_song_id: room.queue[next],
    play_state: "playing",
    play_nonce: room.play_nonce + 1,
  });
}

export const revealSong = (room: Room) => updateRoom(room.id, { status: "revealed" });
export const setPlayState = (room: Room, state: "playing" | "paused") =>
  updateRoom(room.id, { play_state: state });
export const replaySong = (room: Room) =>
  updateRoom(room.id, { play_state: "playing", play_nonce: room.play_nonce + 1 });
export const endGame = (room: Room) => updateRoom(room.id, { status: "ended", play_state: "paused" });

/** Clip length in seconds (0 = whole video). Applies from the next song / next replay. */
export const setClipSeconds = (room: Room, seconds: number) => updateRoom(room.id, { clip_seconds: seconds });

export const setPlaylist = (roomId: string, id: string | null, title: string | null) =>
  updateRoom(roomId, { playlist_id: id, playlist_title: title });

/** Back to the lobby with the same pool (scores reset). */
export async function backToLobby(room: Room): Promise<void> {
  const { error } = await supabase.rpc("reset_scores", { p_room: room.id });
  fail(error);
  await updateRoom(room.id, {
    status: "lobby",
    queue: [],
    queue_index: 0,
    current_song_id: null,
    play_state: "paused",
  });
}

/** Play again immediately with the same pool. */
export async function playAgain(room: Room, songs: Song[]): Promise<void> {
  const { error } = await supabase.rpc("reset_scores", { p_room: room.id });
  fail(error);
  await startGame(room, songs);
}

// ---------------------------------------------------------------- answers & scoring

export async function sendBuzz(roomId: string, songId: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from("answers")
    .insert({ room_id: roomId, song_id: songId, user_id: userId, kind: "buzz" });
  fail(error);
}

export async function sendAnswer(
  roomId: string,
  songId: string,
  userId: string,
  guess: { artist: string; title: string; submitter: string }
): Promise<void> {
  const { error } = await supabase.from("answers").insert({
    room_id: roomId,
    song_id: songId,
    user_id: userId,
    kind: "answer",
    artist_guess: guess.artist.trim() || null,
    title_guess: guess.title.trim() || null,
    submitter_guess: guess.submitter.trim() || null,
  });
  fail(error);
}

export async function awardPoints(roomId: string, userId: string, points: number): Promise<void> {
  const { error } = await supabase.rpc("award_points", {
    p_room: roomId,
    p_user: userId,
    p_points: points,
  });
  fail(error);
}
