import React, { forwardRef, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

type Props = React.VideoHTMLAttributes<HTMLVideoElement> & {
  rotation: number; // 0 | 90 | 180 | 270, display only
  aspect: number; // frame width / height of the box it sits in
  radius?: number;
  hidden?: boolean;
  /** Custom controls that stay upright even when the picture is rotated. */
  withControls?: boolean;
};

const fmt = (s: number) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

/** A <video> rotated for display only. The underlying recording is untouched. */
export const RotatedVideo = forwardRef<HTMLVideoElement, Props>(
  ({ rotation, aspect, radius = 12, hidden, withControls, style, ...videoProps }, ref) => {
    const innerRef = useRef<HTMLVideoElement | null>(null);
    const [playing, setPlaying] = useState(false);
    const [t, setT] = useState(0);
    const [dur, setDur] = useState(0);
    const sideways = rotation % 180 !== 0;

    const setRefs = (el: HTMLVideoElement | null) => {
      innerRef.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) (ref as React.MutableRefObject<HTMLVideoElement | null>).current = el;
    };

    useEffect(() => {
      const v = innerRef.current;
      if (!v || !withControls) return;
      const onTime = () => setT(v.currentTime);
      const onMeta = () => setDur(Number.isFinite(v.duration) ? v.duration : 0);
      const onPlay = () => setPlaying(true);
      const onPause = () => setPlaying(false);
      v.addEventListener("timeupdate", onTime);
      v.addEventListener("loadedmetadata", onMeta);
      v.addEventListener("durationchange", onMeta);
      v.addEventListener("play", onPlay);
      v.addEventListener("pause", onPause);
      v.addEventListener("ended", onPause);
      return () => {
        v.removeEventListener("timeupdate", onTime);
        v.removeEventListener("loadedmetadata", onMeta);
        v.removeEventListener("durationchange", onMeta);
        v.removeEventListener("play", onPlay);
        v.removeEventListener("pause", onPause);
        v.removeEventListener("ended", onPause);
      };
    }, [withControls]);

    return (
      <div className="rot-wrap" style={{ aspectRatio: String(aspect), borderRadius: radius, display: hidden ? "none" : undefined }}>
        <video
          ref={setRefs}
          {...videoProps}
          style={{
            ...style,
            position: "absolute",
            top: "50%",
            left: "50%",
            width: sideways ? `${100 / aspect}%` : "100%",
            height: sideways ? `${aspect * 100}%` : "100%",
            objectFit: "cover",
            transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
          }}
        />
        {withControls && (
          <div className="rot-controls">
            <button
              type="button"
              className="rot-play"
              aria-label={playing ? "Pause" : "Play"}
              onClick={() => {
                const v = innerRef.current;
                if (!v) return;
                if (v.paused) v.play().catch(() => {});
                else v.pause();
              }}
            >
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <input
              className="rot-seek"
              type="range"
              min={0}
              max={dur || 0}
              step={0.1}
              value={Math.min(t, dur || 0)}
              aria-label="Seek"
              onChange={(e) => {
                const v = innerRef.current;
                if (v) v.currentTime = parseFloat(e.target.value);
              }}
            />
            <span className="rot-time mono">
              {fmt(t)} / {fmt(dur)}
            </span>
          </div>
        )}
      </div>
    );
  }
);
RotatedVideo.displayName = "RotatedVideo";
