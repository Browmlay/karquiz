export type RoomStatus = "lobby" | "playing" | "revealed" | "ended";
export type PlayState = "playing" | "paused";

export interface Room {
  id: string;
  code: string;
  host_id: string;
  status: RoomStatus;
  queue: string[];
  queue_index: number;
  current_song_id: string | null;
  play_state: PlayState;
  play_nonce: number;
  /** length of the clip played each round, in seconds. 0 = the whole video */
  clip_seconds: number;
  playlist_id: string | null;
  playlist_title: string | null;
  created_at: string;
  expires_at: string;
}

export interface Participant {
  room_id: string;
  user_id: string;
  nickname: string;
  score: number;
  joined_at: string;
}

export interface Song {
  id: string;
  room_id: string;
  video_id: string;
  title: string;
  channel: string;
  thumbnail_url: string;
  duration_ms: number;
  playable: boolean;
  playlist_item_id: string | null;
  submitted_by: string;
  created_at: string;
}

export interface Answer {
  id: string;
  room_id: string;
  song_id: string;
  user_id: string;
  kind: "buzz" | "answer";
  artist_guess: string | null;
  title_guess: string | null;
  submitter_guess: string | null;
  created_at: string;
}

/** Shape returned by /api/search */
export interface SearchSong {
  videoId: string;
  title: string;
  channel: string;
  durationMs: number;
  thumbnailUrl: string;
}
