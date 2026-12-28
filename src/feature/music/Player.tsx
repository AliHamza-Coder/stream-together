import React, { useEffect, useMemo, useRef, useState } from "react";
import useAuth from "context/AuthContext";
import useChannel from "context/ChannelContext";
import useMember from "context/MemberContext";
import YouTube from "react-youtube";
import useTrack from "context/TrackContext";
import { getStreamProvider, parseVimeoId } from "helpers";
import { subscribeRoom } from "helpers/realtime";
import { BiCollapse, BiExpand } from "react-icons/bi";

const Player = () => {
  const PLAY_DELAY = 0; // seconds
  const wrapperRef = useRef<any>(null);
  const videoRef = useRef<any>(null);
  const vimeoIframeRef = useRef<any>(null);
  const vimeoTime = useRef(0);
  const playbackSampleRef = useRef<any>({ trackId: null, time: null, at: 0 });
  const lastSeekSyncRef = useRef(0);
  const lastRemoteSyncAtRef = useRef(0);
  const isBufferingRef = useRef(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const { userId } = useAuth();
  const { tracks, playNextTrack } = useTrack();
  const {
    channels,
    selectedChannel,
    playTrack,
    pauseTrack,
    seekTrack,
    player,
    setVideoTitle,
    setPlayerState,
    setChannelPresenceState,
    updateChannel,
    getServerNow,
  } = useChannel();
  const { members } = useMember();
  const { position, is_playing, start_at, track_id } =
    channels[selectedChannel] || {};
  const track = tracks[selectedChannel]?.[track_id];
  const trackId = track?.track_id;
  const provider = getStreamProvider(trackId, track?.metadata);
  const isYouTube = provider === "youtube";
  const isVimeo = provider === "vimeo";
  const isDrive = provider === "gdrive";
  const vimeoId = isVimeo ? parseVimeoId(trackId) : null;

  const userMembership = Object.values<any>(members).find(
    (member) =>
      member.user_id === userId && member.channel_id === selectedChannel
  );
  const canControl = ["admin", "creator"].includes(userMembership?.role);

  useEffect(() => {
    const onChange = () =>
      setIsFullscreen(document.fullscreenElement === wrapperRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = async () => {
    const element = wrapperRef.current;
    if (!element) return;
    try {
      if (document.fullscreenElement === element) {
        await document.exitFullscreen();
      } else if (element.requestFullscreen) {
        await element.requestFullscreen();
      }
    } catch (error) {
      // Fullscreen can be blocked by the browser; keep the normal view.
    }
  };

  const getCurrentTime = () => {
    if (!start_at) return 0;
    const serverNow = getServerNow ? getServerNow() : Date.now();
    const startAt = new Date(start_at).getTime();
    if (!Number.isFinite(startAt)) return 0;
    return Math.max(0, (serverNow - startAt) / 1000);
  };

  const getExpectedPosition = (s: any = latest.current) => {
    const base = Number(s.position) || 0;
    if (!s.is_playing) return base;
    return base + (s.getCurrentTime ? s.getCurrentTime() : 0);
  };

  const setPlaybackRateSafe = (rate: number) => {
    try {
      if (isYouTube && typeof player.current?.setPlaybackRate === "function") {
        player.current.setPlaybackRate(rate);
      } else if (videoRef.current && videoRef.current.playbackRate !== rate) {
        videoRef.current.playbackRate = rate;
      }
    } catch {
      // Ignore rate adjustments unsupported by the active player/browser.
    }
  };

  const playNextIfAny = async () => {
    if (!track || !canControl) return;
    const result = await playNextTrack(selectedChannel, track.id);
    if (result?.channel) {
      updateChannel(result.channel);
    }
  };

  useEffect(() => {
    if (!selectedChannel || !userId) return;
    const unsubscribe = subscribeRoom(selectedChannel, userId, (event, payload) => {
      if (event === "__connected" && payload?.reconnected) {
        const s = latest.current;
        if (!s.trackId || s.isDrive) return;
        const expected = getExpectedPosition(s);
        try {
          if (isVimeo) {
            postVimeo("setCurrentTime", expected);
            vimeoTime.current = expected;
          } else {
            s.player?.current?.seekTo?.(expected);
            if (s.is_playing) s.player?.current?.playVideo?.();
            else s.player?.current?.pauseVideo?.();
          }
          setPlaybackRateSafe(1.0);
        } catch {
          // Ignore transient sync errors on reconnect.
        }
      }
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChannel, userId, isVimeo, isDrive]);

  const postVimeo = (method: any, value?: any) => {
    const win = vimeoIframeRef.current?.contentWindow;
    if (!win) return;
    const message = value === undefined ? { method } : { method, value };
    win.postMessage(JSON.stringify(message), "*");
  };

  const latest = useRef<any>({});
  latest.current = {
    is_playing,
    position,
    track,
    tracks,
    trackId,
    selectedChannel,
    canControl,
    playTrack,
    pauseTrack,
    seekTrack,
    playNextTrack,
    setPlayerState,
    setVideoTitle,
    setChannelPresenceState,
    player,
    getCurrentTime,
    playNextIfAny,
  };

  // Reset seek detection whenever shared playback state changes so synced
  // seeks from another device/admin are not mistaken for a local seek.
  useEffect(() => {
    playbackSampleRef.current = {
      trackId: trackId ?? null,
      time: null,
      at: 0,
    };
  }, [trackId, position, is_playing, start_at]);

  // ------- YouTube handlers -------
  const onReady = (e) => {
    player.current = e.target;
    playbackSampleRef.current = {
      trackId: latest.current.trackId ?? null,
      time: null,
      at: 0,
    };
    setVideoTitle(e.target.videoTitle);
    const s = latest.current;
    if (!s.is_playing) {
      e.target.seekTo(s.position || 0);
      e.target.pauseVideo();
    } else {
      e.target.seekTo(
        (s.position || 0) + s.getCurrentTime() + PLAY_DELAY
      );
      e.target.playVideo();
    }
  };

  const onStateChange = (e) => {
    const ENDED = (window as any).YT.PlayerState.ENDED;
    const PLAYING = (window as any).YT.PlayerState.PLAYING;
    const PAUSED = (window as any).YT.PlayerState.PAUSED;
    const BUFFERING = (window as any).YT.PlayerState.BUFFERING;
    const playerTime = e.target.getCurrentTime();
    const duration = e.target.getDuration();
    const pauseStates = [PAUSED, ENDED];

    if (e.data === ENDED) {
      isBufferingRef.current = false;
      playNextIfAny();
      return;
    }

    if (e.data === BUFFERING) {
      isBufferingRef.current = true;
      return;
    }

    if (e.data === PLAYING && isBufferingRef.current) {
      isBufferingRef.current = false;
      const expected = getExpectedPosition(latest.current);
      if (Math.abs(expected - playerTime) > 1.0) {
        try {
          e.target.seekTo(expected, true);
        } catch {
          // Ignore transient seek errors.
        }
      }
      setPlaybackRateSafe(1.0);
    }

    if (e.data === PLAYING) {
      setChannelPresenceState(true);
    } else {
      setChannelPresenceState(false);
    }

    if (document.hidden) {
      if (e.data === PLAYING && !is_playing) {
        e.target.pauseVideo();
      } else if (pauseStates.includes(e.data) && is_playing) {
        e.target.playVideo();
      }
      return;
    }

    setPlayerState(e.data);

    if (!canControl) return;
    // Ignore state echoes triggered by a remote sync command so a receiver
    // never re-broadcasts a stale playerTime back to the room.
    if (Date.now() - lastRemoteSyncAtRef.current < 800) return;
    if (e.data === PLAYING && !is_playing) {
      playTrack({ position: playerTime, duration });
    } else if (pauseStates.includes(e.data) && is_playing) {
      pauseTrack({ position: playerTime, duration });
    }
  };

  // ------- Direct video handlers -------
  const onVideoLoaded = () => {
    const video = videoRef.current;
    if (!video) return;
    const s = latest.current;
    playbackSampleRef.current = {
      trackId: s.trackId ?? null,
      time: null,
      at: 0,
    };
    player.current = {
      playVideo: () => video.play().catch(() => {}),
      pauseVideo: () => video.pause(),
      seekTo: (time) => {
        if (Number.isFinite(time)) video.currentTime = time;
      },
      getCurrentTime: () => video.currentTime || 0,
      getDuration: () => video.duration || 0,
      getVideoData: () => ({ title: track?.metadata?.title || "" }),
    };
    setVideoTitle(s.track?.metadata?.title || "Video");
    if (!s.is_playing) {
      video.currentTime = s.position || 0;
      video.pause();
      setPlayerState(2);
    } else {
      video.currentTime =
        (s.position || 0) + s.getCurrentTime() + PLAY_DELAY;
      video.play().catch(() => {});
      setPlayerState(1);
    }
  };

  const onVideoPlay = () => {
    setPlayerState(1);
    setChannelPresenceState(true);
    const video = videoRef.current;
    if (isBufferingRef.current && video) {
      isBufferingRef.current = false;
      const expected = getExpectedPosition(latest.current);
      if (Math.abs(expected - (video.currentTime || 0)) > 1.0) {
        video.currentTime = expected;
      }
      video.playbackRate = 1.0;
    }
    if (canControl && video && !is_playing) {
      playTrack({
        position: video.currentTime || 0,
        duration: video.duration || 0,
      });
    }
  };

  const onVideoWaiting = () => {
    isBufferingRef.current = true;
  };

  const onVideoPause = () => {
    setPlayerState(2);
    setChannelPresenceState(false);
    const video = videoRef.current;
    if (canControl && is_playing) {
      pauseTrack({
        position: video?.currentTime ?? position,
        duration: video?.duration ?? undefined,
      });
    }
  };

  const onVideoSeeked = () => {
    const video = videoRef.current;
    const s = latest.current;
    if (!video || !s.canControl) return;
    const actual = Number(video.currentTime);
    if (!Number.isFinite(actual)) return;
    const expected =
      (s.position || 0) + (s.is_playing ? s.getCurrentTime() : 0);
    if (Math.abs(actual - expected) < 0.75) return;
    const now = Date.now();
    if (now - lastSeekSyncRef.current < 250) return;
    lastSeekSyncRef.current = now;
    let duration: number | undefined;
    if (Number.isFinite(Number(video.duration)) && video.duration > 0) {
      duration = Number(video.duration);
    }
    s.seekTrack?.({
      position: actual,
      duration,
      isPlaying: Boolean(s.is_playing),
    });
    playbackSampleRef.current = {
      trackId: s.trackId ?? null,
      time: null,
      at: now,
    };
  };

  const onVideoEnded = () => {
    setPlayerState(0);
    playNextIfAny();
  };

  // ------- Vimeo messaging bridge -------
  useEffect(() => {
    if (!isVimeo || !vimeoId) return;
    const post = (method: any, value?: any) => {
      const win = vimeoIframeRef.current?.contentWindow;
      if (!win) return;
      const message = value === undefined ? { method } : { method, value };
      win.postMessage(JSON.stringify(message), "*");
    };

    const onMessage = (event) => {
      if (!event.origin.includes("player.vimeo.com")) return;
      let data = event.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch (error) {
          return;
        }
      }
      if (!data || typeof data !== "object") return;
      const s = latest.current;

      if (data.method === "getCurrentTime" && typeof data.value === "number") {
        vimeoTime.current = data.value;
        return;
      }

      if (data.event === "ready") {
        s.player.current = {
          playVideo: () => post("play"),
          pauseVideo: () => post("pause"),
          seekTo: (time) => {
            if (Number.isFinite(time)) {
              post("setCurrentTime", time);
              vimeoTime.current = time;
            }
          },
          getCurrentTime: () => vimeoTime.current || 0,
          getDuration: () => 0,
          getVideoData: () => ({ title: s.track?.metadata?.title || "" }),
        };
        post("addEventListener", "play");
        post("addEventListener", "pause");
        post("addEventListener", "ended");
        if (s.is_playing) {
          post("setCurrentTime", s.position + s.getCurrentTime() + PLAY_DELAY);
          post("play");
        } else {
          post("setCurrentTime", s.position);
          post("pause");
        }
        return;
      }

      if (data.event === "play") {
        s.setPlayerState(1);
        s.setChannelPresenceState(true);
        if (s.canControl && !s.is_playing) {
          s.playTrack({
            position: vimeoTime.current || 0,
            duration: latest.current.player.current?.getDuration?.() || 0,
          });
        }
        return;
      }

      if (data.event === "pause") {
        s.setPlayerState(2);
        s.setChannelPresenceState(false);
        if (s.canControl && s.is_playing) {
          s.pauseTrack({ position: vimeoTime.current || 0 });
        }
        return;
      }

      if (data.event === "ended") {
        s.setPlayerState(0);
        s.playNextIfAny?.();
      }
    };

    window.addEventListener("message", onMessage);
    const tickId = setInterval(() => {
      if (latest.current.is_playing) vimeoTime.current += 1;
      post("getCurrentTime");
    }, 1000);

    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(tickId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVimeo, vimeoId]);

  useEffect(() => {
    const syncedPosition =
      (position || 0) + (is_playing ? getCurrentTime() : 0);
    lastRemoteSyncAtRef.current = Date.now();
    isBufferingRef.current = false;
    if (isVimeo) {
      postVimeo("setCurrentTime", syncedPosition);
      vimeoTime.current = syncedPosition;
      return;
    }
    if (!player.current || isDrive) return;
    try {
      if (isYouTube) {
        if (typeof player.current?.seekTo !== "function") return;
        const current = Number(player.current?.getCurrentTime?.());
        if (!Number.isFinite(current) || Math.abs(current - syncedPosition) > 0.35) {
          player.current.seekTo(syncedPosition, true);
        }
      } else if (videoRef.current) {
        if (Math.abs((videoRef.current.currentTime || 0) - syncedPosition) > 0.35) {
          videoRef.current.currentTime = syncedPosition;
        }
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position, is_playing, start_at, isDrive, trackId]);

  useEffect(() => {
    if (isVimeo) {
      postVimeo(is_playing ? "play" : "pause");
      return;
    }
    if (isDrive) return;
    const currentPlayer = player.current;
    if (!currentPlayer) return;
    try {
      if (!is_playing) {
        currentPlayer.pauseVideo?.();
      } else {
        currentPlayer.playVideo?.();
      }
    } catch (error) {
      // Player can still be loading; onReady handles the next sync.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [is_playing, start_at, isVimeo, isDrive, trackId]);

  // Drift correction loop every 4 seconds:
  // - |diff| > 1.0s: hard seek to expected and reset playbackRate = 1.0
  // - 0.2s < |diff| <= 1.0s: smoothly adjust playbackRate (0.95 or 1.05)
  // - |diff| <= 0.2s: reset playbackRate = 1.0
  useEffect(() => {
    if (!is_playing || isDrive || !trackId) return;
    const intervalId = setInterval(() => {
      const s = latest.current;
      if (!s.is_playing || isBufferingRef.current) return;
      const currentPlayer = s.player?.current;
      if (
        !currentPlayer ||
        typeof currentPlayer.getCurrentTime !== "function" ||
        typeof currentPlayer.seekTo !== "function"
      ) {
        return;
      }
      const expected = getExpectedPosition(s);
      const actual = Number(currentPlayer.getCurrentTime());
      if (!Number.isFinite(actual) || !Number.isFinite(expected)) return;
      const diff = actual - expected; // positive = local is ahead
      const absDiff = Math.abs(diff);
      if (absDiff > 1.0) {
        try {
          currentPlayer.seekTo(expected, true);
          setPlaybackRateSafe(1.0);
        } catch (error) {
          // Ignore transient seek errors while the player is loading.
        }
      } else if (absDiff > 0.2 && !isVimeo) {
        setPlaybackRateSafe(diff > 0 ? 0.95 : 1.05);
      } else {
        setPlaybackRateSafe(1.0);
      }
    }, 4000);
    return () => {
      clearInterval(intervalId);
      setPlaybackRateSafe(1.0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [is_playing, position, trackId, isDrive, isVimeo]);

  // When a phone returns from the background (or reconnects), jump straight
  // to the shared timestamp instead of waiting for the next drift check.
  useEffect(() => {
    const resyncNow = () => {
      if (document.hidden) return;
      const s = latest.current;
      if (!s.trackId || s.isDrive) return;
      const syncedPosition =
        (s.position || 0) + (s.is_playing ? s.getCurrentTime() : 0);
      playbackSampleRef.current = {
        trackId: s.trackId,
        time: null,
        at: 0,
      };
      if (isVimeo) {
        postVimeo(isVimeo ? "setCurrentTime" : "", syncedPosition);
        // Vimeo readiness is handled by its message bridge.
        return;
      }
      const currentPlayer = s.player?.current;
      if (!currentPlayer) return;
      try {
        currentPlayer.seekTo?.(syncedPosition, true);
        if (s.is_playing) currentPlayer.playVideo?.();
        else currentPlayer.pauseVideo?.();
      } catch (error) {
        // Ignore transient seek/play errors while the player is loading.
      }
    };
    document.addEventListener("visibilitychange", resyncNow);
    window.addEventListener("focus", resyncNow);
    window.addEventListener("online", resyncNow);
    return () => {
      document.removeEventListener("visibilitychange", resyncNow);
      window.removeEventListener("focus", resyncNow);
      window.removeEventListener("online", resyncNow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVimeo, isDrive]);

  // Controllers can seek anywhere using the player controls. YouTube/Vimeo
  // do not expose a seek event, so detect a jump in playhead and broadcast it
  // to the channel so every member restarts from the same timestamp.
  useEffect(() => {
    if (!canControl || !trackId || isDrive) return;
    const intervalId = setInterval(() => {
      const s = latest.current;
      if (!s.trackId) return;
      const currentPlayer = s.player?.current;
      if (
        !currentPlayer ||
        typeof currentPlayer.getCurrentTime !== "function"
      ) {
        return;
      }
      let actual = NaN;
      try {
        actual = Number(currentPlayer.getCurrentTime());
      } catch (error) {
        return;
      }
      if (!Number.isFinite(actual)) return;
      const now = Date.now();
      const sample = playbackSampleRef.current;
      if (sample.trackId === s.trackId && sample.time !== null) {
        const elapsed = Math.max(0, (now - sample.at) / 1000);
        const delta = actual - sample.time;
        const seekedBackward = delta < -0.75;
        const seekedForward = delta > elapsed + 1.0;
        if (
          (seekedBackward || seekedForward) &&
          now - lastSeekSyncRef.current > 200
        ) {
          lastSeekSyncRef.current = now;
          let duration: number | undefined;
          try {
            const value =
              typeof currentPlayer.getDuration === "function"
                ? Number(currentPlayer.getDuration())
                : NaN;
            if (Number.isFinite(value) && value > 0) duration = value;
          } catch (error) {
            duration = undefined;
          }
          s.seekTrack?.({
            position: actual,
            duration,
            isPlaying: Boolean(s.is_playing),
          });
          playbackSampleRef.current = {
            trackId: s.trackId,
            time: null,
            at: now,
          };
          return;
        }
      }
      playbackSampleRef.current = {
        trackId: s.trackId,
        time: actual,
        at: now,
      };
    }, 150);
    return () => clearInterval(intervalId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canControl, trackId, isDrive]);

  const youtubeOpts = useMemo(
    () => ({
      width: "100%",
      height: "100%",
      playerVars: {
        autoplay: 1 as const,
        enablejsapi: 1 as const,
        disablekb: 1 as const,
        origin: process.env.NEXT_PUBLIC_BASE_URL,
      },
    }),
    []
  );

  return (
    <div
      ref={wrapperRef}
      className="stream-player relative w-full aspect-video overflow-hidden bg-black"
    >
      {trackId && isYouTube && (
        <div
          className={`w-full h-full ${
            canControl ? "" : "pointer-events-none"
          }`}
        >
          <YouTube
            key={trackId}
            videoId={trackId}
            className="w-full h-full"
            iframeClassName="w-full h-full"
            opts={youtubeOpts}
            onReady={onReady}
            onStateChange={onStateChange}
          />
        </div>
      )}
      {trackId && isVimeo && vimeoId && (
        <iframe
          key={vimeoId}
          ref={vimeoIframeRef}
          src={`https://player.vimeo.com/video/${vimeoId}?api=1&autoplay=1&controls=${
            canControl ? 1 : 0
          }&title=0&byline=0&portrait=0`}
          className={`w-full h-full bg-black ${
            canControl ? "" : "pointer-events-none"
          }`}
          allow="autoplay; fullscreen; picture-in-picture"
          title={track?.metadata?.title || "Vimeo video"}
        />
      )}
      {trackId && isDrive && (
        <iframe
          key={trackId}
          src={`https://drive.google.com/file/d/${trackId}/preview`}
          className={`w-full h-full bg-black ${
            canControl ? "" : "pointer-events-none"
          }`}
          allow="autoplay; fullscreen; picture-in-picture"
          allowFullScreen
          title={track?.metadata?.title || "Google Drive video"}
        />
      )}
      {trackId && !isYouTube && !isVimeo && !isDrive && (
        <video
          key={trackId}
          ref={videoRef}
          src={trackId}
          className={`w-full h-full object-contain bg-black ${
            canControl ? "" : "pointer-events-none"
          }`}
          controls={canControl}
          playsInline
          onLoadedMetadata={onVideoLoaded}
          onPlay={onVideoPlay}
          onPlaying={onVideoPlay}
          onWaiting={onVideoWaiting}
          onPause={onVideoPause}
          onSeeked={onVideoSeeked}
          onEnded={onVideoEnded}
        />
      )}
      {trackId && (
        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen player"}
          title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          className="absolute top-2 right-2 z-20 flex h-9 w-9 items-center justify-center rounded-lg bg-black/65 text-white shadow-lg hover:bg-black/85 backdrop-blur-sm"
        >
          {isFullscreen ? (
            <BiCollapse className="text-xl" />
          ) : (
            <BiExpand className="text-xl" />
          )}
        </button>
      )}
    </div>
  );
};

export default Player;
