# BlindTest Party ♪ (YouTube edition)

A lightweight multiplayer music blind test for family and friends. **Everything here is free**: no Apple Developer fee,
no subscription for anybody.

The host creates a room and shares a link or QR code. Players join from their phones (no account, no app), search
**YouTube**, and add songs to a shared pool. The host connects their YouTube account, and every song added is copied
into a playlist on the host's account. Then the host runs the game: songs play on the host's device (put it on a
speaker), everybody buzzes and answers on their phones.

**Stack:** React + TypeScript + Vite + Tailwind · Supabase (Postgres, Realtime, anonymous auth) · Vercel (one serverless function) · YouTube Data API v3 + YouTube IFrame Player + Google Identity Services.

---

## How it works

```
Players' phones ──/api/search──▶ Vercel function ──(API key)──▶ YouTube Data API   (search, 101 quota units)
       │
       └── add song ──▶ Supabase (rooms, songs, answers, realtime) ◀── all devices stay in sync

Host's browser ── Google sign-in (OAuth, token stays in the browser) ──▶ YouTube: create playlist, add/remove items
Host's browser ── YouTube IFrame Player ──▶ plays a clip of the current song (only device with sound)
```

* **Players** never log in anywhere. Supabase gives each browser an invisible anonymous identity.
* **Search** runs on the server with your API key, only for visitors holding a valid room session. Results show
  thumbnail, title, channel and duration. Players cannot start any video. Search runs on submit (not as you type) to save quota.
* **Playlist**: the host signs in with Google (button in the lobby), then creates a new private playlist
  (`BlindTest Party ABC123`) or picks an existing one. The host's browser copies each new song into it using the host's
  own token, so no Google secret or refresh token is ever stored on a server. Removing a song from the pool removes it
  from the playlist too.
* **Playback** happens only on the host's device through the official YouTube embedded player. The host chooses the clip
  length (10 / 20 / 30 / 45 / 60 s or the full video). A clip starts at a random point of the video. The picture is
  covered by an anonymous animation until the host reveals the answer, then the video is shown to the host.
* **Game control** is host-only, enforced by Supabase Row Level Security.

---

## Project structure

```
blindtest-party/
├── api/search.ts              # Vercel function: YouTube search (API key stays server-side)
├── supabase/
│   ├── schema.sql             # tables, RLS, RPCs, realtime  ← run this first
│   └── cleanup.sql            # optional pg_cron job to purge expired rooms
├── src/
│   ├── lib/
│   │   ├── supabase.ts        # client + anonymous session
│   │   ├── useRoom.ts         # realtime state (rooms/participants/songs/answers)
│   │   ├── youtube.ts         # Google sign-in (GIS) + playlist API calls
│   │   ├── useYouTubeHost.ts  # host: sign-in state + keeps the playlist in sync with the pool
│   │   ├── useYouTubePlayer.ts# host: YouTube player, clip start/stop, autoplay unlock
│   │   ├── actions.ts · api.ts · types.ts · format.ts
│   ├── components/            # SongSearch, SongPool, YouTubeCard, ClipPicker, HostPlayer, MysteryArt, ShareCard (QR)…
│   └── pages/                 # Home, RoomPage, Lobby, Game, End
├── .env.example · vercel.json · package.json
```

---

## Setup (all free)

### 1. Supabase

1. Create a free project at <https://supabase.com>.
2. **Authentication → Providers → Anonymous** → enable **Allow anonymous sign-ins**.
3. **SQL Editor → New query** → paste all of `supabase/schema.sql` → **Run**.
   (It recreates the tables, so run it on a fresh project, or accept that it wipes old BlindTest data.)
4. **Project Settings → API**: copy the **Project URL** and the **anon public key**.
5. *(Optional)* enable **pg_cron** and run `supabase/cleanup.sql`. Not required: expired rooms are also purged whenever a room is created.

### 2. Google Cloud (YouTube API key + sign-in for the host)

No billing account or credit card is needed for the YouTube Data API's free quota.

1. Go to <https://console.cloud.google.com/> → create a project (e.g. "BlindTest Party").
2. **APIs & Services → Library** → search **YouTube Data API v3** → **Enable**.
3. **APIs & Services → Credentials → Create credentials → API key**. Open the key and under *API restrictions* choose
   **Restrict key → YouTube Data API v3**. This is `YOUTUBE_API_KEY`.
4. **APIs & Services → OAuth consent screen** (Google may call it *Google Auth Platform*):
   * User type **External**, fill in the app name (BlindTest Party), your email as support/developer contact.
   * **Scopes**: add `https://www.googleapis.com/auth/youtube`.
   * Keep **Publishing status: Testing**.
   * **Test users → Add users**: add the **Google account of every person who will host** (up to 100). Only these accounts can sign in.
5. **Credentials → Create credentials → OAuth client ID** → type **Web application**.
   * **Authorized JavaScript origins**: add `http://localhost:3000` (local) and your Vercel URL, e.g. `https://blindtest-party.vercel.app`.
   * No redirect URI is needed.
   * Copy the **Client ID**. This is `VITE_GOOGLE_CLIENT_ID`. (The client secret is not used.)

What the host will see: while the app is in "Testing", Google shows *"Google hasn't verified this app"*. Click **Continue** (via "Advanced").
This is normal for a private app. In Testing mode Google also expires the host's consent after about 7 days, so the host just signs in again.

### 3. Environment variables

| Variable | Where | Secret? | Description |
|---|---|---|---|
| `VITE_SUPABASE_URL` | frontend + server | no | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | frontend + server | no (protected by RLS) | Supabase anon key |
| `VITE_GOOGLE_CLIENT_ID` | frontend | no | Google OAuth Web client ID (optional: without it, no playlist copy) |
| `YOUTUBE_API_KEY` | server only | **yes** | YouTube Data API key |

Locally: `cp .env.example .env` and fill it in. **Never commit `.env`** (it is in `.gitignore`).

### 4. Run locally

```bash
npm install
npm i -g vercel
vercel dev          # serves the app AND /api/search on http://localhost:3000
```

`vercel dev` is needed (not `npm run dev`) so the search function runs. Google sign-in accepts `http://localhost:3000`
because you added it as an authorized origin.

### 5. GitHub + Vercel

```bash
git init && git add . && git status     # check that no .env is listed
git commit -m "BlindTest Party"
git branch -M main
git remote add origin git@github.com:<you>/blindtest-party.git
git push -u origin main
```

On <https://vercel.com/new> import the repository (preset **Vite**), add the four environment variables, **Deploy**.
Then add the Vercel URL to the **Authorized JavaScript origins** of your Google OAuth client (step 2.5).

---

## Playing

1. **Host**: nickname → *Create a room* → in the lobby tap **Connect YouTube**, then create or pick a playlist.
   Share the link / QR code.
2. **Players** open the link, pick a nickname, search, and tap **+ Add**. Duplicates are blocked.
3. When at least 3 songs are in the pool (`MIN_SONGS` in `src/pages/Lobby.tsx`), the host picks the **play length** and taps **Start**.
4. Songs are shuffled and play on the host's device, hidden. Players **BUZZ** (the host's player pauses on the first buzz)
   and/or send a written guess (artist, title, who added it).
5. The host **reveals**, then awards points with the **+1 Artist / +1 Title / +1 Who** toggles (manual validation). *Next song.*
6. End screen: ranking, winner, **Play again with the same pool**.

---

## Quotas (the free YouTube limit)

The free allowance is **10,000 units per day for the whole Google project**, reset at midnight Pacific time (9:00 in France).

| Action | Cost | Per day |
|---|---|---|
| One search (any player) | 101 | ≈ 99 searches |
| Adding a song to the playlist | 50 | |
| Removing a song from the playlist | 50 | |
| Creating a playlist / listing playlists | 50 / 1 | |

A song found and kept costs about 150 units, so roughly **60 songs per day** with playlist copying (about 99 searches
without it). Plenty for one family evening. If the limit is reached, searches show a clear message, and the playlist
copy pauses (the game itself keeps working with the songs already in the pool). You can request more quota from Google if you ever need it.

---

## Limitations

* **The host's device must stay open** during the lobby and the game. It plays the music, auto-pauses on buzz, and copies songs to the YouTube playlist. If the host closes the tab, copying resumes when they reopen it (same browser = same host).
* **Google sign-in is limited to test users** you list in Google Cloud (up to 100). Each host needs to be added once. Making the app public would require Google's verification process, which this private app avoids.
* **The host signs in to Google each session** (the access token lasts about an hour and is kept only in the browser tab).
* **YouTube terms**: the video is embedded with the official player. Covering the picture with an animation until the reveal is not something YouTube explicitly allows, so keep the app private (family and friends) and don't publish it publicly or monetise it.
* **Ads**: YouTube may show an ad before some videos on the host's device. The clip timer starts after the ad.
* **Some videos can't be played** (embedding disabled, region-blocked, removed). Search already filters most; any that still fail are marked "can't be played" and skipped automatically.
* **Search covers music videos** (category "Music", 30 s to 15 min). Live streams and long mixes are filtered out. Results are YouTube's, so they can include covers, lyric videos and live versions.
* **Hidden answers are hidden by the interface, not by the database.** Titles are stored in the pool so the game can run; a technically skilled player could read them from network traffic. Fine for a family game.
* **The clip's start point is random** and may land on a spoken intro in some videos. Use *Replay* (same segment) or *Skip*.
* **iPhone**: browsers ignore the volume slider on iOS; use the hardware buttons. A "Tap to start the sound" button appears if autoplay is blocked.
* **Playlists remain on YouTube** after the room expires (rooms are deleted 24 h after the host's last activity). Delete the playlist in YouTube whenever you like.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Search API not found" | You ran plain `vite`. Use `vercel dev` or deploy. |
| "YOUTUBE_API_KEY is not configured" | Add it in Vercel → Settings → Environment Variables, then redeploy. |
| "The YouTube API key is invalid" / 403 | Check the key, that **YouTube Data API v3** is enabled, and the key restriction. |
| Google popup: "Error 400: origin_mismatch" | Add your exact site URL to *Authorized JavaScript origins* of the OAuth client. |
| Google popup: "Access blocked: app has not completed verification" | Add the host's Google account under **OAuth consent screen → Test users**. |
| Songs aren't copied to the playlist | Is the host signed in (YouTube card in the lobby) and the page still open? Use **Retry failed**. |
| "Anonymous sign-ins are disabled" | Enable them in Supabase → Authentication → Providers. |
| Players don't see each other's songs live | Re-run `schema.sql` (it enables Realtime on the tables). |
| No sound on the host device | Tap **Tap to start the sound**; check the phone's silent switch and volume. |

## License
MIT. Not affiliated with YouTube or Google. YouTube is a trademark of Google LLC.
