"use client";

import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/** Camera QR reader for the store iPad. Calls onScan(text) once per distinct code (debounced 4 s). */
export function QrScanner({ onScan }: { onScan: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const last = useRef<{ text: string; at: number }>({ text: "", at: 0 });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const video = videoRef.current;
    if (!video || !ctx) return;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "user", width: { ideal: 640 } } })
      .then((s) => { stream = s; video.srcObject = s; return video.play(); })
      .then(() => {
        const tick = () => {
          if (video.readyState === video.HAVE_ENOUGH_DATA) {
            canvas.width = video.videoWidth; canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
            if (code?.data) {
              const now = Date.now();
              if (code.data !== last.current.text || now - last.current.at > 4000) { last.current = { text: code.data, at: now }; onScan(code.data); }
            }
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Camera unavailable"));
    return () => { cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
  }, [onScan]);

  return (
    <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3]">
      <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
      <div className="absolute inset-0 border-[3px] border-white/40 m-10 rounded-lg pointer-events-none" />
      {error && <div className="absolute inset-0 flex items-center justify-center text-white text-sm p-4 text-center">{error}. Use the PIN pad instead.</div>}
    </div>
  );
}
