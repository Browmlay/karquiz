import { useCallback, useEffect, useRef, useState } from "react";

interface Options {
  videoId: string | null;
  durationMs: number;
  /** 0 = play the whole video */
  clipSeconds: number;
  /** Bumps every time the host (re)starts the current song. */
  nonce: number;
  /** Room says "playing". */
  shouldPlay: boolean;
  /** 0..100 */
  volume: number;
  /** Video cannot be played (removed, private, embedding disabled…). */
  onUnavailable: () => void;
  /** The clip reached its end. */
  onClipEnd: () => void;
}

type AnyWindow = Window & { onYouTubeIframeAPIReady?: () => void };

let apiPromise: Promise<void> | null = null;

function loadYouTubeApi(): Promise<void> {
  if (typeof YT !== "undefined" && YT.Player) return Promise.resolve();
  if (!apiPromise) {
    apiPromise = new Promise<void>((resolve) => {
      const w = window as AnyWindow;
      const previous = w.onYouTubeIframeAPIReady;
      w.onYouTubeIframeAPIReady = () => {
        previous?.();
        resolve();
      };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      s.onerror = () => {
        apiPromise = null;
      };
      document.head.appendChild(s);
    });
  }
  return apiPromise;
}

/** Choose where in the video the clip starts: skip the very beginning, stay clear of the end. */
export function pickStart(durationSec: number, clip: number): number {
  if (!clip || durationSec <= clip + 10) return 0;
  const lo = Math.min(durationSec * 0.1, 20);
  const hi = durationSec - clip - 5;
  if (hi <= lo) return Math.max(0, Math.floor(hi));
  return Math.floor(lo + Math.random() * (hi - lo));
}

/**
 * Drives the hidden-by-overlay YouTube player on the HOST's device only.
 * The room state (current song, play/pause, nonce, clip length) decides what plays.
 */
export function useYouTubePlayer(opts: Options) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YT.Player | null>(null);
  const o = useRef(opts);
  o.current = opts;

  const [ready, setReady] = useState(false);
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [ended, setEnded] = useState(false);
  const [position, setPosition] = useState(0);
  const [clipLength, setClipLength] = useState(0);

  const endedRef = useRef(false);
  const segment = useRef({ start: 0, length: 0, clip: false });
  const starts = useRef(new Map<string, number>());
  const unlockTimer = useRef<number | undefined>(undefined);

  const finishClip = useCallback(() => {
    if (endedRef.current) return;
    endedRef.current = true;
    setEnded(true);
    o.current.onClipEnd();
  }, []);

  // Create the player once
  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) return;
    let destroyed = false;
    let player: YT.Player | null = null;
    const target = document.createElement("div");
    holder.appendChild(target);

    void loadYouTubeApi().then(() => {
      if (destroyed) return;
      player = new YT.Player(target, {
        width: "100%",
        height: "100%",
        playerVars: {
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          iv_load_policy: 3,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            if (destroyed) return;
            playerRef.current = player;
            setReady(true);
          },
          onStateChange: (e) => {
            if (destroyed) return;
            if (e.data === YT.PlayerState.PLAYING) {
              window.clearTimeout(unlockTimer.current);
              setNeedsUnlock(false);
            } else if (e.data === YT.PlayerState.ENDED) {
              finishClip();
            }
          },
          onError: () => {
            if (!destroyed) o.current.onUnavailable();
          },
        },
      });
    });

    return () => {
      destroyed = true;
      window.clearTimeout(unlockTimer.current);
      playerRef.current = null;
      setReady(false);
      try {
        player?.destroy();
      } catch {
        /* ignore */
      }
      holder.innerHTML = "";
    };
  }, [finishClip]);

  const loadClip = useCallback(() => {
    const p = playerRef.current;
    const { videoId, durationMs, clipSeconds, shouldPlay } = o.current;
    if (!p || !videoId) return;

    const durSec = durationMs / 1000;
    const clip = clipSeconds > 0 && durSec > clipSeconds + 3 ? clipSeconds : 0; // short videos play in full
    const key = `${videoId}|${clip}`;
    let start = starts.current.get(key);
    if (start === undefined) {
      start = pickStart(durSec, clip);
      starts.current.set(key, start);
    }

    segment.current = { start, length: clip || durSec, clip: clip > 0 };
    setClipLength(clip || durSec);
    setPosition(0);
    endedRef.current = false;
    setEnded(false);

    const args: YT.VideoByIdSettings = { videoId, startSeconds: start };
    if (clip) args.endSeconds = start + clip;

    if (shouldPlay) {
      p.loadVideoById(args);
      window.clearTimeout(unlockTimer.current);
      unlockTimer.current = window.setTimeout(() => {
        const st = playerRef.current?.getPlayerState();
        if (o.current.shouldPlay && !endedRef.current && st !== YT.PlayerState.PLAYING && st !== YT.PlayerState.BUFFERING) {
          setNeedsUnlock(true); // the browser blocked autoplay: ask the host to tap
        }
      }, 3500);
    } else {
      p.cueVideoById(args);
    }
  }, []);

  // New song, or "replay"
  useEffect(() => {
    if (ready) loadClip();
  }, [ready, opts.videoId, opts.nonce, loadClip]);

  // Pause / resume
  useEffect(() => {
    const p = playerRef.current;
    if (!ready || !p || !opts.videoId) return;
    if (opts.shouldPlay) {
      if (endedRef.current) loadClip();
      else p.playVideo();
    } else {
      p.pauseVideo();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.shouldPlay, ready]);

  // Volume (host's device only)
  useEffect(() => {
    if (ready) playerRef.current?.setVolume(Math.min(100, Math.max(0, opts.volume)));
  }, [ready, opts.volume]);

  // Progress + safety net for the end of the clip
  useEffect(() => {
    if (!ready) return;
    const id = window.setInterval(() => {
      const p = playerRef.current;
      if (!p) return;
      const { start, length, clip } = segment.current;
      const pos = Math.min(Math.max(p.getCurrentTime() - start, 0), length);
      setPosition(pos);
      if (clip && !endedRef.current && pos >= length - 0.15 && p.getPlayerState() === YT.PlayerState.PLAYING) {
        p.pauseVideo();
        finishClip();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [ready, finishClip]);

  const unlock = useCallback(() => {
    setNeedsUnlock(false);
    playerRef.current?.playVideo();
  }, []);

  return { holderRef, ready, needsUnlock, unlock, ended, position, clipLength };
}
