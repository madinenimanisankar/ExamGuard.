import { useEffect, useRef, useState } from "react";
import { Camera, Mic, ShieldCheck, VideoOff, Info } from "lucide-react";
import { Button } from "@/components/ui/button";

const EVENT_COOLDOWN_MS = 30000;

// Optional, consent-based client-side camera & microphone check.
// Processes frame luminance, native browser FaceDetector (if available), and audio RMS
// strictly locally in memory — NO raw video or audio is ever recorded or uploaded.
export default function MediaMonitor({ onEvent }) {
  const [consent, setConsent] = useState("pending"); // pending | granted | declined
  const [camOk, setCamOk] = useState(false);
  const [micOk, setMicOk] = useState(false);
  const [cvMode, setCvMode] = useState("checking"); // native_face_detector | heuristic_only
  const [error, setError] = useState("");
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const lastEmitRef = useRef({});

  const enableMedia = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera/microphone API is unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: true });
      streamRef.current = stream;
      setCamOk(stream.getVideoTracks().some((t) => t.readyState === "live"));
      setMicOk(stream.getAudioTracks().some((t) => t.readyState === "live"));
      setConsent("granted");

      stream.getVideoTracks().forEach((track) => {
        track.onended = () => {
          setCamOk(false);
          onEvent?.("camera_lost", { detail: "Video track ended" });
        };
      });
    } catch {
      setError("Camera or microphone permission was denied. You may continue without media checks or allow access in your browser.");
    }
  };

  useEffect(() => {
    if (consent !== "granted" || !streamRef.current) return undefined;
    const stream = streamRef.current;
    if (videoRef.current) videoRef.current.srcObject = stream;

    const emitWithCooldown = (type, meta) => {
      const now = Date.now();
      if (now - (lastEmitRef.current[type] || 0) < EVENT_COOLDOWN_MS) return;
      lastEmitRef.current[type] = now;
      onEvent?.(type, meta);
    };

    let faceDetector = null;
    try {
      if (typeof window !== "undefined" && typeof window.FaceDetector === "function") {
        faceDetector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 4 });
        setCvMode("native_face_detector");
      } else {
        setCvMode("heuristic_only");
      }
    } catch {
      setCvMode("heuristic_only");
    }

    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let darkStreak = 0;
    let missingFaceStreak = 0;
    let multiFaceStreak = 0;

    const vidTimer = setInterval(async () => {
      const vid = videoRef.current;
      if (!vid || vid.readyState < 2 || !ctx) return;
      ctx.drawImage(vid, 0, 0, 160, 120);
      const data = ctx.getImageData(0, 0, 160, 120).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 32) {
        sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
      }
      const avgLum = sum / (data.length / 32);
      if (avgLum < 8) {
        darkStreak += 1;
        if (darkStreak >= 3) {
          emitWithCooldown("camera_obscured", { detail: `Low luminance (${avgLum.toFixed(1)})` });
        }
      } else {
        darkStreak = 0;
      }

      if (faceDetector && avgLum >= 8) {
        try {
          const faces = await faceDetector.detect(canvas);
          if (faces.length === 0) {
            missingFaceStreak += 1;
            multiFaceStreak = 0;
            if (missingFaceStreak >= 3) {
              emitWithCooldown("face_missing", { detail: "No face detected in webcam frame (browser FaceDetector)" });
            }
          } else if (faces.length > 1) {
            multiFaceStreak += 1;
            missingFaceStreak = 0;
            if (multiFaceStreak >= 2) {
              emitWithCooldown("multiple_faces", { detail: `${faces.length} faces detected in webcam frame` });
            }
          } else {
            missingFaceStreak = 0;
            multiFaceStreak = 0;
          }
        } catch {
          setCvMode("heuristic_only");
          faceDetector = null;
        }
      }
    }, 2000);

    // Lightweight local audio RMS energy check (sustained speech/noise indicator)
    let audioCtx = null;
    let audTimer = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && stream.getAudioTracks().length > 0) {
        audioCtx = new AC();
        const src = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        let loudStreak = 0;
        audTimer = setInterval(() => {
          analyser.getByteTimeDomainData(samples);
          let sq = 0;
          for (let i = 0; i < samples.length; i += 2) {
            const v = (samples[i] - 128) / 128;
            sq += v * v;
          }
          const rms = Math.sqrt(sq / (samples.length / 2));
          if (rms > 0.08) {
            loudStreak += 1;
            if (loudStreak >= 3) {
              emitWithCooldown("audio_activity", { detail: `Sustained audio RMS ${rms.toFixed(2)}` });
            }
          } else {
            loudStreak = 0;
          }
        }, 1500);
      }
    } catch { /* ignore unsupported audio context */ }

    return () => {
      clearInterval(vidTimer);
      if (audTimer) clearInterval(audTimer);
      if (audioCtx) audioCtx.close().catch(() => {});
    };
  }, [consent, onEvent]);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  if (consent === "declined") {
    return (
      <div className="mb-4 flex items-center justify-between rounded-xl border bg-muted/40 px-4 py-2 text-xs text-muted-foreground print:hidden" data-testid="media-monitor-declined">
        <span className="flex items-center gap-1.5"><VideoOff className="h-3.5 w-3.5" /> Optional camera/microphone monitoring skipped by candidate.</span>
        <button type="button" onClick={() => setConsent("pending")} className="font-semibold text-primary hover:underline">Enable</button>
      </div>
    );
  }

  if (consent === "pending") {
    return (
      <div className="mb-4 rounded-xl border bg-card p-4 text-xs print:hidden" data-testid="media-consent-banner">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-2xl">
            <p className="flex items-center gap-1.5 font-semibold text-foreground">
              <ShieldCheck className="h-4 w-4 text-primary" /> Optional Camera &amp; Microphone Check (Consent Required)
            </p>
            <p className="mt-1 text-muted-foreground">
              If enabled, your browser checks camera visibility and background audio RMS loudness locally. <strong>No raw video or audio is recorded, stored, or uploaded</strong> — only metadata indicators are sent.
            </p>
            {error && <p className="mt-1 text-destructive">{error}</p>}
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setConsent("declined")} data-testid="media-skip-button">Continue without</Button>
            <Button size="sm" onClick={enableMedia} data-testid="media-enable-button">Allow &amp; enable</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2 text-xs print:hidden" data-testid="media-monitor-active">
      <div className="flex flex-wrap items-center gap-4">
        <span className={`inline-flex items-center gap-1 font-medium ${camOk ? "text-emerald-700" : "text-amber-700"}`}>
          <Camera className="h-3.5 w-3.5" /> Camera {camOk ? "active (local)" : "inactive"}
        </span>
        <span className={`inline-flex items-center gap-1 font-medium ${micOk ? "text-emerald-700" : "text-amber-700"}`}>
          <Mic className="h-3.5 w-3.5" /> Microphone {micOk ? "active (local)" : "inactive"}
        </span>
        <span className="inline-flex items-center gap-1 text-muted-foreground" data-testid="media-cv-mode">
          <Info className="h-3.5 w-3.5" />
          {cvMode === "native_face_detector"
            ? "Face check: browser FaceDetector + luminance + audio RMS (no recording)"
            : "Heuristic mode: luminance + audio RMS (browser FaceDetector unavailable; no recording)"}
        </span>
      </div>
      <video ref={videoRef} autoPlay muted playsInline className="h-10 w-14 rounded border object-cover" />
    </div>
  );
}
