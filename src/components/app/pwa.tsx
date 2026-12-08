"use client";

import { useEffect, useState } from "react";

/** Registers the service worker and offers push notifications. Rendered once in the /app layout. */
export function Pwa({ vapidPublicKey, subscribed }: { vapidPublicKey: string | null; subscribed: boolean }) {
  const [state, setState] = useState<"idle" | "on" | "off" | "unsupported" | "denied">(subscribed ? "on" : "idle");
  const [installable, setInstallable] = useState<Event | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) { queueMicrotask(() => setState("unsupported")); return; }
    navigator.serviceWorker.register("/sw.js").catch(() => setState("unsupported"));
    const onPrompt = (e: Event) => { e.preventDefault(); setInstallable(e); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  async function enablePush() {
    if (!vapidPublicKey || !("PushManager" in window)) { setState("unsupported"); return; }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { setState("denied"); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) });
    await fetch("/api/app/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
    setState("on");
  }

  return (
    <div className="flex gap-2 flex-wrap">
      {installable && (
        <button className="btn-secondary btn-sm" onClick={async () => { const e = installable as Event & { prompt: () => Promise<void> }; await e.prompt(); setInstallable(null); }}>
          Install app
        </button>
      )}
      {state === "idle" && vapidPublicKey && <button className="btn-secondary btn-sm" onClick={enablePush}>Turn on notifications</button>}
      {state === "on" && <span className="text-xs text-green-700 self-center">Notifications on</span>}
      {state === "denied" && <span className="text-xs text-red-700 self-center">Notifications blocked in browser settings</span>}
    </div>
  );
}

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
