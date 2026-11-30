import { useEffect, useRef, useState } from "react";
import type { FaceLandmarker, FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import { dependencies } from "../../../package.json";
import type { LivenessChallenge, LivenessReport } from "../../lib/attendance-api";
import { Button, Icon } from "../shared";
import type { LiveCameraCaptureResult } from "./LiveCameraCapture";
import { createChallenge, LIVENESS_CHALLENGES, observeChallenge } from "./liveness-challenge";
import type { FaceSignals } from "./liveness-challenge";
import "./liveness-camera.css";

export interface LivenessCameraCaptureResult extends LiveCameraCaptureResult {
  liveness: LivenessReport;
}

interface Props {
  onConfirm: (result: LivenessCameraCaptureResult) => void;
  onCancel: () => void;
  onFail?: (reason: string) => void;
}

const PROMPT: Record<LivenessChallenge, string> = {
  BLINK: "Parpadea una vez.",
  TURN_LEFT: "Gira ligeramente la cabeza hacia tu izquierda.",
  TURN_RIGHT: "Gira ligeramente la cabeza hacia tu derecha.",
  SMILE: "Sonríe y mantén la sonrisa un instante.",
};
const CAMERA_SETUP_TIMEOUT = 30_000;
const CHALLENGE_TIMEOUT = 20_000;
const MODEL_ERROR = "La prueba de vida no está disponible en este dispositivo. Reintenta o usa otro dispositivo compatible.";

function readSignals(result: FaceLandmarkerResult): FaceSignals | null {
  if (result.faceLandmarks.length !== 1) return null;
  const [face] = result.faceLandmarks;
  const [blendshapes] = result.faceBlendshapes;
  const forehead = face[10], chin = face[152], nose = face[1], left = face[234], right = face[454];
  if (!forehead || !chin || !nose || !left || !right || !blendshapes) return null;
  const width = right.x - left.x;
  const height = chin.y - forehead.y;
  const centerX = (left.x + right.x) / 2;
  const centerY = (forehead.y + chin.y) / 2;
  if (width < 0.12 || height < 0.29 || height > 0.72
      || Math.abs(centerX - 0.5) > 0.16 || Math.abs(centerY - 0.5) > 0.16) return null;

  const values = new Map(blendshapes.categories.map(({ categoryName, score }) => [categoryName, score]));
  const blinkLeft = values.get("eyeBlinkLeft");
  const blinkRight = values.get("eyeBlinkRight");
  const smileLeft = values.get("mouthSmileLeft");
  const smileRight = values.get("mouthSmileRight");
  if (blinkLeft === undefined || blinkRight === undefined || smileLeft === undefined || smileRight === undefined) {
    return null;
  }
  return {
    yaw: (nose.x - centerX) / (width / 2),
    blink: Math.min(blinkLeft, blinkRight),
    smile: Math.min(smileLeft, smileRight),
  };
}

async function captureFrame(video: HTMLVideoElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) throw new Error("Invalid camera frame");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("JPEG encoding failed")), "image/jpeg", 0.82);
  });
}

export function LivenessCameraCapture({ onConfirm, onCancel, onFail }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const confirmRef = useRef(onConfirm);
  const failRef = useRef(onFail);
  const [attempt, setAttempt] = useState(0);
  const [prompt, setPrompt] = useState("Iniciando cámara y prueba de vida…");
  const [frameRatio, setFrameRatio] = useState(4 / 3);
  const [aligned, setAligned] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { confirmRef.current = onConfirm; }, [onConfirm]);
  useEffect(() => { failRef.current = onFail; }, [onFail]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let active = true;
    let stream: MediaStream | undefined;
    let detector: FaceLandmarker | undefined;
    let raf = 0;
    let timer = 0;
    let startedAt = 0;
    let lastFrameAt = -Infinity;
    let lastVideoTime = -1;
    let usingGpu = true;
    const random = crypto.getRandomValues(new Uint32Array(1))[0];
    const type = LIVENESS_CHALLENGES[random % LIVENESS_CHALLENGES.length];
    let challenge = createChallenge(type);

    function closeDetector() {
      const instance = detector;
      detector = undefined;
      try { instance?.close(); } catch { /* Lost graphics context is already unusable. */ }
    }
    function release() {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => {
        track.removeEventListener("ended", onTrackEnded);
        track.stop();
      });
      stream = undefined;
      video!.srcObject = null;
      closeDetector();
    }
    function fail(message: string) {
      if (!active) return;
      active = false;
      release();
      setError(message);
      failRef.current?.(message);
    }
    const onVisibilityChange = () => {
      if (document.hidden) fail("La prueba se interrumpió. Reintenta con la aplicación visible.");
    };
    const onTrackEnded = () => fail("La cámara se desconectó. Reintenta para volver a abrirla.");
    document.addEventListener("visibilitychange", onVisibilityChange);

    setAligned(false);
    setError(null);
    setPrompt("Iniciando cámara y prueba de vida…");
    timer = window.setTimeout(() => fail("La cámara o el modelo tardaron demasiado en iniciar. Reintenta."), CAMERA_SETUP_TIMEOUT);

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        fail("La cámara requiere un navegador compatible y una conexión HTTPS.");
        return;
      }
      try {
        const opened = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: { ideal: "user" }, width: { ideal: 640 }, height: { ideal: 480 } },
        });
        if (!active) {
          opened.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = opened;
        opened.getVideoTracks().forEach((track) => track.addEventListener("ended", onTrackEnded, { once: true }));
        video!.srcObject = opened;
        await video!.play();
        if (!active) return;
        if (video!.videoWidth && video!.videoHeight) setFrameRatio(video!.videoWidth / video!.videoHeight);
      } catch {
        fail("No se pudo abrir la cámara frontal. Comprueba el permiso y vuelve a intentarlo.");
        return;
      }

      try {
        const { FaceLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
        if (!active) return;
        const assets = `${import.meta.env.BASE_URL}mediapipe/`;
        const files = await FilesetResolver.forVisionTasks(`${assets}vision-${dependencies["@mediapipe/tasks-vision"]}`);
        const init = (delegate: "GPU" | "CPU") => FaceLandmarker.createFromOptions(files, {
          baseOptions: { delegate, modelAssetPath: `${assets}face-landmarker-1/face_landmarker.task` },
          runningMode: "VIDEO",
          numFaces: 2,
          outputFaceBlendshapes: true,
        });

        async function startDetector(delegate: "GPU" | "CPU") {
          if (!active) return;
          usingGpu = delegate === "GPU";
          const next = await init(delegate);
          if (!active) { next.close(); return; }
          detector = next;
          challenge = createChallenge(type);
          lastVideoTime = -1;
          lastFrameAt = -Infinity;
          startedAt = performance.now();
          window.clearTimeout(timer);
          timer = window.setTimeout(() => fail("Se agotó el tiempo. Reintenta con buena iluminación."), CHALLENGE_TIMEOUT);
          setAligned(false);
          setPrompt("Centra tu rostro en el óvalo y mira al frente.");
          raf = requestAnimationFrame(tick);
        }

        function tick(now: number) {
          if (!active || !detector) return;
          if (video!.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video!.currentTime !== lastVideoTime
                && now - lastFrameAt >= 65) {
            if (now - lastFrameAt > 400) challenge = createChallenge(type);
            lastFrameAt = now;
            lastVideoTime = video!.currentTime;
            try {
              const signals = readSignals(detector.detectForVideo(video!, now));
              challenge = observeChallenge(challenge, signals, now);
            } catch {
              closeDetector();
              if (usingGpu) {
                window.clearTimeout(timer);
                timer = window.setTimeout(() => fail(MODEL_ERROR), CAMERA_SETUP_TIMEOUT);
                setAligned(false);
                setPrompt("Reiniciando la detección facial…");
                void startDetector("CPU").catch(() => fail(MODEL_ERROR));
              } else fail(MODEL_ERROR);
              return;
            }
            setAligned(challenge.phase !== "align");
            if (challenge.phase === "complete") {
              const capturedAtIso = new Date().toISOString();
              const report: LivenessReport = {
                verified: true, challengeType: type, score: Number(challenge.score.toFixed(4)),
                completedAtIso: capturedAtIso, durationMs: Math.max(1, Math.round(now - startedAt)),
              };
              const image = captureFrame(video!);
              release();
              setPrompt("Guardando la fotografía…");
              void image.then((blob) => {
                if (!active) return;
                active = false;
                confirmRef.current({ blob, capturedAtIso, liveness: report });
              }).catch(() => fail("No se pudo guardar la fotografía. Reintenta la prueba."));
              return;
            }
            setPrompt(challenge.phase === "align" ? "Centra tu rostro en el óvalo y mira al frente."
              : challenge.phase === "gesture" || type === "BLINK" ? PROMPT[type] : "Vuelve a mirar al frente.");
          }
          raf = requestAnimationFrame(tick);
        }

        try { await startDetector("GPU"); }
        catch { await startDetector("CPU"); }
      } catch {
        fail(MODEL_ERROR);
      }
    }
    void start();

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      release();
    };
  }, [attempt]);

  return (
    <div className="pn-live-camera">
      <div className="pn-live-camera-header">
        <strong><Icon name="photo_camera" size={18} /> Prueba de vida activa</strong>
      </div>
      <div className="pn-liveness-stage" style={{ aspectRatio: frameRatio, maxWidth: 340 * frameRatio }}>
        <video ref={videoRef} autoPlay playsInline muted aria-label="Vista previa de cámara frontal" />
        <svg className="pn-liveness-guide" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <ellipse className={aligned && !error ? "is-aligned" : undefined} cx="50" cy="50" rx="28" ry="39" />
        </svg>
      </div>
      {error ? <p className="pn-info" role="alert">{error}</p> : <p role="status">{prompt}</p>}
      <div className="pn-live-camera-actions">
        <Button secondary onClick={onCancel}>Cancelar</Button>
        {error && <Button onClick={() => setAttempt((previous) => previous + 1)}>Reintentar</Button>}
      </div>
    </div>
  );
}
