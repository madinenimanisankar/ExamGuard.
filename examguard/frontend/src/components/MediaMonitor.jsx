import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Mic, ShieldCheck, VideoOff, CheckCircle2, AlertTriangle } from "lucide-react";
import http from "@/utils/api";
import { Button } from "@/components/ui/button";

const EVENT_COOLDOWN_MS = 10000;
const SNAPSHOT_INTERVAL_MS = 25000;
const VIRTUAL_DEVICE_RE = /obs\s*virtual|manycam|snap\s*camera|splitcam|youcam|camtwist|epoccam|droidcam|iriun|xsplit|vb-?audio|virtual\s*cable|voicemeeter/i;

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// Consent-based local proctoring monitor + encrypted-origin media evidence saving.
// Runs offline TinyFaceDetector + faceLandmark68TinyNet (@vladmandic/face-api from /models),
// luminance check, adaptive Web Audio RMS energy check, and saves periodic snapshots & short WebM clips.
export default function MediaMonitor({ sessionId, onEvent, required = false, onStatusChange }) {
  const [consent, setConsent] = useState("pending"); // pending | granted | declined
  const [camOk, setCamOk] = useState(false);
  const [micOk, setMicOk] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [cvMode, setCvMode] = useState("initializing"); // faceapi_ready | native_face_detector | heuristic_only
  const [faceState, setFaceState] = useState("checking"); // ok | missing | multiple | obscured | away | checking
  const [nudge, setNudge] = useState("");
  const [virtualWarn, setVirtualWarn] = useState("");
  const [savedCount, setSavedCount] = useState(0);
  const [error, setError] = useState("");
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const lastEmitRef = useRef({});
  const faceApiRef = useRef(null);

  const uploadCapture = useCallback(
    async ({ kind, mimeType, trigger, dataUrl, blob = null }) => {
      if (!sessionId || (!dataUrl && !blob)) return;
      if (dataUrl && dataUrl.length > 740000 && !blob) return;
      try {
        const presign = await http
          .post(`/attempts/session/${sessionId}/media/presign`, { kind, mimeType })
          .then((r) => r.data)
          .catch(() => ({ mode: "mongodb" }));

        if (presign?.mode === "s3" && presign.uploadUrl && presign.objectUrl) {
          let binaryBlob = blob;
          if (!binaryBlob && dataUrl) {
            binaryBlob = await (await fetch(dataUrl)).blob();
          }
          if (binaryBlob) {
            const putResp = await fetch(presign.uploadUrl, { method: "PUT", body: binaryBlob });
            if (putResp.ok) {
              await http.post(`/attempts/session/${sessionId}/media`, {
                kind,
                mimeType,
                trigger,
                storageProvider: "s3",
                objectKey: presign.key || "",
                objectUrl: presign.objectUrl,
                capturedAt: new Date().toISOString(),
              });
              setSavedCount((c) => c + 1);
              return;
            }
          }
        }

        if (dataUrl && dataUrl.length <= 740000) {
          await http.post(`/attempts/session/${sessionId}/media`, {
            kind,
            mimeType,
            trigger,
            storageProvider: "mongodb",
            dataUrl,
            capturedAt: new Date().toISOString(),
          });
          setSavedCount((c) => c + 1);
        }
      } catch {
        /* ignore transient upload errors so exam runner is never interrupted */
      }
    },
    [sessionId]
  );

  const captureSnapshot = useCallback(
    (trigger = "periodic") => {
      const vid = videoRef.current;
      if (!vid || vid.readyState < 2 || !sessionId) return;
      try {
        const c = document.createElement("canvas");
        c.width = 320;
        c.height = 240;
        const ctx = c.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(vid, 0, 0, 320, 240);
        const dataUrl = c.toDataURL("image/jpeg", 0.65);
        uploadCapture({ kind: "snapshot", mimeType: "image/jpeg", trigger, dataUrl });
      } catch { /* ignore */ }
    },
    [sessionId, uploadCapture]
  );

  const recordShortClip = useCallback(
    (kind = "video", trigger = "periodic", durationMs = 3500) => {
      const stream = streamRef.current;
      if (!stream || !sessionId || typeof MediaRecorder === "undefined") return;
      try {
        const targetStream = kind === "audio" ? new MediaStream(stream.getAudioTracks()) : stream;
        if (targetStream.getTracks().length === 0) return;

        const preferredMime =
          kind === "audio"
            ? ["audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m))
            : ["video/webm;codecs=vp8,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
        const options = preferredMime
          ? { mimeType: preferredMime, videoBitsPerSecond: 180000, audioBitsPerSecond: 32000 }
          : { videoBitsPerSecond: 180000, audioBitsPerSecond: 32000 };

        const rec = new MediaRecorder(targetStream, options);
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data?.size > 0) chunks.push(e.data); };
        rec.onstop = async () => {
          try {
            const mime = rec.mimeType || (kind === "audio" ? "audio/webm" : "video/webm");
            const blob = new Blob(chunks, { type: mime });
            if (blob.size < 100) return;
            const dataUrl = blob.size <= 540000 ? await blobToDataUrl(blob) : "";
            uploadCapture({ kind, mimeType: mime, trigger, dataUrl, blob });
          } catch { /* ignore */ }
        };
        rec.start();
        setTimeout(() => { if (rec.state === "recording") rec.stop(); }, durationMs);
      } catch { /* ignore unsupported MediaRecorder configs */ }
    },
    [sessionId, uploadCapture]
  );

  const enableMedia = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera/microphone API is unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: true });
      const videoLive = stream.getVideoTracks().some((t) => t.readyState === "live");
      const audioLive = stream.getAudioTracks().some((t) => t.readyState === "live");
      if (required && (!videoLive || !audioLive)) {
        stream.getTracks().forEach((t) => t.stop());
        setCamOk(videoLive);
        setMicOk(audioLive);
        setError("Both camera video and microphone (audio/voice) access are required before the exam can appear.");
        return;
      }
      streamRef.current = stream;
      setCamOk(videoLive);
      setMicOk(audioLive);
      setConsent("granted");

      const virtualLabels = [...stream.getVideoTracks(), ...stream.getAudioTracks()]
        .map((t) => String(t.label || "").trim())
        .filter((lbl) => lbl && VIRTUAL_DEVICE_RE.test(lbl));
      if (virtualLabels.length > 0) {
        const joined = [...new Set(virtualLabels)].join(", ");
        setVirtualWarn(`Virtual camera/audio flagged: ${joined}`);
        onEvent?.("camera_obscured", { detail: `Virtual media device detected (${joined})`, virtualDevice: true });
      } else {
        setVirtualWarn("");
      }

      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && stream.getAudioTracks().length > 0 && !audioCtxRef.current) {
        try {
          audioCtxRef.current = new AC();
          if (audioCtxRef.current.state === "suspended") audioCtxRef.current.resume().catch(() => {});
        } catch { /* ignore */ }
      }

      stream.getVideoTracks().forEach((track) => {
        track.onended = () => {
          setCamOk(false);
          onEvent?.("camera_lost", { detail: "Video track ended" });
        };
      });
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          setMicOk(false);
          onEvent?.("mic_lost", { detail: "Microphone track ended" });
        };
      });
    } catch {
      setError(
        required
          ? "Camera and microphone (audio/voice) permissions are required to unlock and view this examination."
          : "Camera or microphone permission was denied. Allow access or continue without media checks."
      );
    }
  };

  useEffect(() => {
    if (consent !== "granted" || !streamRef.current) return undefined;
    const stream = streamRef.current;
    if (videoRef.current) videoRef.current.srcObject = stream;

    let cancelled = false;
    const emitWithCooldown = (type, meta, onTriggered) => {
      const now = Date.now();
      if (now - (lastEmitRef.current[type] || 0) < EVENT_COOLDOWN_MS) return;
      lastEmitRef.current[type] = now;
      onEvent?.(type, meta);
      onTriggered?.();
    };

    let faceDetector = null;
    (async () => {
      try {
        const fapi = await import("@vladmandic/face-api");
        await Promise.all([
          fapi.nets.tinyFaceDetector.loadFromUri("/models"),
          fapi.nets.faceLandmark68TinyNet.loadFromUri("/models"),
        ]);
        if (!cancelled) {
          faceApiRef.current = fapi;
          setCvMode("faceapi_ready");
        }
      } catch {
        try {
          if (typeof window !== "undefined" && typeof window.FaceDetector === "function") {
            faceDetector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 4 });
            if (!cancelled) setCvMode("native_face_detector");
          } else if (!cancelled) {
            setCvMode("heuristic_only");
          }
        } catch {
          if (!cancelled) setCvMode("heuristic_only");
        }
      }
    })();

    const initCapTimer = setTimeout(() => {
      captureSnapshot("session_start");
      recordShortClip("video", "session_start_clip", 3000);
    }, 2500);
    const periodicTimer = setInterval(() => {
      captureSnapshot("periodic");
    }, SNAPSHOT_INTERVAL_MS);

    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let darkStreak = 0;
    let missingFaceStreak = 0;
    let multiFaceStreak = 0;
    let awayStreak = 0;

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
      if (avgLum < 10) {
        darkStreak += 1;
        setFaceState("obscured");
        if (darkStreak >= 2) {
          emitWithCooldown("camera_obscured", { detail: `Low luminance (${avgLum.toFixed(1)})` }, () => captureSnapshot("camera_obscured"));
        }
        return;
      }
      darkStreak = 0;

      if (faceApiRef.current) {
        try {
          const fapi = faceApiRef.current;
          const detections = await fapi
            .detectAllFaces(vid, new fapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 }))
            .withFaceLandmarks(true);
          if (detections.length === 0) {
            missingFaceStreak += 1;
            multiFaceStreak = 0;
            awayStreak = 0;
            setFaceState("missing");
            if (missingFaceStreak === 1) {
              setNudge("No face visible — please center yourself in front of the camera");
            }
            if (missingFaceStreak >= 2) {
              setNudge("");
              emitWithCooldown("face_missing", { detail: "No face detected in webcam frame" }, () => {
                captureSnapshot("face_missing");
                recordShortClip("video", "face_missing", 3000);
              });
            }
          } else if (detections.length > 1) {
            multiFaceStreak += 1;
            missingFaceStreak = 0;
            awayStreak = 0;
            setFaceState("multiple");
            setNudge("");
            if (multiFaceStreak >= 2) {
              emitWithCooldown("multiple_faces", { detail: `${detections.length} faces detected in webcam frame` }, () => {
                captureSnapshot("multiple_faces");
                recordShortClip("video", "multiple_faces", 3000);
              });
            }
          } else {
            missingFaceStreak = 0;
            multiFaceStreak = 0;
            const lm = detections[0]?.landmarks;
            const jaw = lm?.getJawOutline?.();
            const nose = lm?.getNose?.();
            let turnedAway = false;
            if (jaw?.length >= 17 && nose?.length >= 4) {
              const span = Math.max(1, jaw[16].x - jaw[0].x);
              const ratio = (nose[3].x - jaw[0].x) / span;
              if (ratio < 0.25 || ratio > 0.75) turnedAway = true;
            }
            if (turnedAway) {
              awayStreak += 1;
              setFaceState("away");
              if (awayStreak === 1) {
                setNudge("Head turned away — please look toward your exam screen");
              }
              if (awayStreak >= 2) {
                setNudge("");
                emitWithCooldown("head_pose_away", { detail: "Head turned away from screen (68-point landmarks)" }, () => {
                  captureSnapshot("head_pose_away");
                });
              }
            } else {
              awayStreak = 0;
              setNudge("");
              setFaceState("ok");
            }
          }
          return;
        } catch {
          faceApiRef.current = null;
          setCvMode("heuristic_only");
        }
      }

      if (faceDetector) {
        try {
          const faces = await faceDetector.detect(canvas);
          if (faces.length === 0) {
            missingFaceStreak += 1;
            multiFaceStreak = 0;
            setFaceState("missing");
            if (missingFaceStreak >= 2) {
              emitWithCooldown("face_missing", { detail: "No face detected in webcam frame" }, () => captureSnapshot("face_missing"));
            }
          } else if (faces.length > 1) {
            multiFaceStreak += 1;
            missingFaceStreak = 0;
            setFaceState("multiple");
            if (multiFaceStreak >= 2) {
              emitWithCooldown("multiple_faces", { detail: `${faces.length} faces detected in webcam frame` }, () => captureSnapshot("multiple_faces"));
            }
          } else {
            missingFaceStreak = 0;
            multiFaceStreak = 0;
            setFaceState("ok");
          }
        } catch {
          faceDetector = null;
          setCvMode("heuristic_only");
        }
      } else {
        setFaceState("ok");
      }
    }, 2000);

    let audTimer = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const audioCtx = audioCtxRef.current || (AC && stream.getAudioTracks().length > 0 ? new AC() : null);
      if (audioCtx && stream.getAudioTracks().length > 0) {
        audioCtxRef.current = audioCtx;
        if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
        const src = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        let loudStreak = 0;
        const calibrationSamples = [];
        let speechThreshold = 0.028;
        audTimer = setInterval(() => {
          if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
          analyser.getByteTimeDomainData(samples);
          let sq = 0;
          for (let i = 0; i < samples.length; i += 2) {
            const v = (samples[i] - 128) / 128;
            sq += v * v;
          }
          const rms = Math.sqrt(sq / (samples.length / 2));
          setAudioLevel(Math.min(100, Math.round(rms * 400)));
          if (calibrationSamples.length < 3) {
            calibrationSamples.push(rms);
            if (calibrationSamples.length === 3) {
              const avgAmbient = calibrationSamples.reduce((a, b) => a + b, 0) / 3;
              speechThreshold = Math.min(0.12, Math.max(0.028, avgAmbient * 2.2));
            }
            return;
          }
          if (rms > speechThreshold) {
            loudStreak += 1;
            if (loudStreak >= 2) {
              emitWithCooldown("audio_activity", { detail: `Sustained voice/noise detected (RMS ${rms.toFixed(2)})` }, () => {
                recordShortClip("audio", "audio_activity", 3500);
              });
            }
          } else {
            loudStreak = 0;
          }
        }, 1200);
      }
    } catch { /* ignore unsupported audio context */ }

    return () => {
      cancelled = true;
      clearTimeout(initCapTimer);
      clearInterval(periodicTimer);
      clearInterval(vidTimer);
      if (audTimer) clearInterval(audTimer);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [consent, onEvent, captureSnapshot, recordShortClip]);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  useEffect(() => {
    onStatusChange?.({
      ready: consent === "granted" && camOk && micOk,
      camOk,
      micOk,
      consent,
    });
  }, [consent, camOk, micOk, onStatusChange]);

  if (consent === "declined" && !required) {
    return (
      <div className="mb-4 flex items-center justify-between rounded-xl border bg-muted/40 px-4 py-2 text-xs text-muted-foreground print:hidden" data-testid="media-monitor-declined">
        <span className="flex items-center gap-1.5"><VideoOff className="h-3.5 w-3.5" /> Optional camera/microphone monitoring skipped by candidate.</span>
        <button type="button" onClick={() => setConsent("pending")} className="font-semibold text-primary hover:underline">Enable</button>
      </div>
    );
  }

  if (consent === "pending" || (required && consent === "declined")) {
    return (
      <div className="mb-4 rounded-xl border bg-card p-4 text-xs print:hidden" data-testid="media-consent-banner">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-2xl">
            <p className="flex items-center gap-1.5 font-semibold text-foreground">
              <ShieldCheck className="h-4 w-4 text-primary" /> Camera, Face &amp; Microphone (Audio/Voice) Proctoring {required ? "(Required to View Exam)" : "(Consent Required)"}
            </p>
            <p className="mt-1 text-muted-foreground">
              {required
                ? "Both camera video and microphone audio/voice must be enabled before questions appear. Monitors face presence and room voice levels for HR review."
                : "Monitors face presence and room audio levels in real time and saves periodic webcam snapshots & flagged video/audio evidence clips securely for HR review."}
            </p>
            {error && <p className="mt-1 text-destructive" data-testid="media-error-message">{error}</p>}
          </div>
          <div className="flex gap-2">
            {!required && (
              <Button size="sm" variant="outline" onClick={() => setConsent("declined")} data-testid="media-skip-button">Continue without</Button>
            )}
            <Button size="sm" onClick={enableMedia} data-testid="media-enable-button">Allow Camera &amp; Mic</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2 text-xs print:hidden" data-testid="media-monitor-active">
      <div className="flex flex-wrap items-center gap-4">
        <span className={`inline-flex items-center gap-1 font-medium ${camOk ? "text-emerald-700" : "text-amber-700"}`}>
          <Camera className="h-3.5 w-3.5" /> Camera {camOk ? "active" : "inactive"}
        </span>
        <span className={`inline-flex items-center gap-1.5 font-medium ${micOk ? "text-emerald-700" : "text-amber-700"}`}>
          <Mic className="h-3.5 w-3.5" /> Voice/Audio {micOk ? "active" : "inactive"}
          {micOk && (
            <span className="inline-block h-1.5 w-10 overflow-hidden rounded-full bg-muted" title={`Voice level ${audioLevel}%`}>
              <span className="block h-full bg-emerald-500 transition-all" style={{ width: `${Math.max(8, audioLevel)}%` }} />
            </span>
          )}
        </span>
        <span className={`inline-flex items-center gap-1 font-medium ${faceState === "ok" ? "text-emerald-700" : "text-amber-700"}`} data-testid="media-cv-mode">
          {faceState === "ok" ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
          {faceState === "missing"
            ? "Alert: No face detected"
            : faceState === "multiple"
              ? "Alert: Multiple faces detected"
              : faceState === "away"
                ? "Alert: Looking away from screen"
                : faceState === "obscured"
                  ? "Alert: Camera covered/dark"
                  : cvMode === "faceapi_ready"
                    ? "Face & head-pose tracking active"
                  : cvMode === "native_face_detector"
                    ? "Browser FaceDetector active"
                    : "Heuristic cam & audio active"}
        </span>
        {sessionId && (
          <span className="text-muted-foreground" data-testid="media-saved-count">
            Saved clips/frames: <strong>{savedCount}</strong>
          </span>
        )}
        {nudge && (
          <span className="rounded bg-amber-100 px-2 py-0.5 font-medium text-amber-800" data-testid="media-gentle-nudge">
            {nudge}
          </span>
        )}
        {virtualWarn && (
          <span className="rounded bg-red-100 px-2 py-0.5 font-medium text-red-800" data-testid="media-virtual-warning">
            {virtualWarn}
          </span>
        )}
      </div>
      <video ref={videoRef} autoPlay muted playsInline className="h-10 w-14 rounded border object-cover" />
    </div>
  );
}
