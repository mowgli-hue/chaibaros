"use client";

import { useCallback, useState, useTransition } from "react";
import { QrScanner } from "./qr-scanner";
import type { PunchResult } from "@/actions/kiosk";

export function Kiosk({ locationId, locationName, punchPin, punchQr }: { locationId: string; locationName: string; punchPin: (locationId: string, pin: string) => Promise<PunchResult>; punchQr: (locationId: string, payload: string) => Promise<PunchResult>; }) {
  const [pin, setPin] = useState("");
  const [result, setResult] = useState<PunchResult | null>(null);
  const [pending, start] = useTransition();
  const show = (r: PunchResult) => { setResult(r); setTimeout(() => setResult(null), 5000); };
  const submitPin = (p: string) => start(async () => { const r = await punchPin(locationId, p); setPin(""); show(r); });
  const onScan = useCallback((text: string) => start(async () => show(await punchQr(locationId, text))), [locationId, punchQr]);

  return (
    <div className="grid md:grid-cols-2 gap-6 items-start">
      <div className="card">
        <h2 className="font-semibold mb-2">Scan your badge</h2>
        <QrScanner onScan={onScan} />
        <p className="text-xs text-[#7a6a5c] mt-2">Open the Team app → Me, hold the QR up to the camera.</p>
      </div>
      <div className="card">
        <h2 className="font-semibold mb-2">Or enter your PIN · {locationName}</h2>
        <div className="text-center text-4xl tracking-[0.6em] h-14 font-mono">{"•".repeat(pin.length)}</div>
        <div className="grid grid-cols-3 gap-2 mt-2">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0", "OK"].map((k) => (
            <button key={k} disabled={pending} onClick={() => { if (k === "⌫") setPin((p) => p.slice(0, -1)); else if (k === "OK") { if (pin.length >= 4) submitPin(pin); } else if (pin.length < 6) setPin((p) => p + k); }} className={`rounded-xl py-5 text-2xl font-semibold ${k === "OK" ? "bg-[var(--chai)] text-white" : "bg-[#f3eee6]"} active:scale-95`}>{k}</button>
          ))}
        </div>
      </div>
      {result && (
        <div className={`md:col-span-2 rounded-xl p-6 text-center text-2xl font-semibold ${result.ok ? (result.action === "in" ? "bg-green-100 text-green-900" : "bg-amber-100 text-amber-900") : "bg-red-100 text-red-900"}`}>
          {result.ok ? `${result.name} — clocked ${result.action === "in" ? "IN" : "OUT"} at ${result.time}` : result.error}
          {result.ok && result.hint && <div className="text-sm font-normal mt-1">{result.hint}</div>}
        </div>
      )}
    </div>
  );
}
