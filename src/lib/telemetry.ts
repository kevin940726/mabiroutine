const TELEMETRY_ENDPOINT = "https://mabiroutine-worker.kaihao.workers.dev/telemetry";
export const TELEMETRY_OPT_OUT_KEY = "mabiroutine:telemetry";
const TELEMETRY_LAST_KEY = "mabiroutine:telemetry:last";
const THROTTLE_MS = 6 * 60 * 60 * 1000;

export type WebTelemetrySnapshot = {
  linkOn: boolean;
  linkConn: boolean;
  sync: boolean;
  chars: number;
  theme: string;
};

export function telemetryEnabled(): boolean {
  try {
    return localStorage.getItem(TELEMETRY_OPT_OUT_KEY) !== "off";
  } catch {
    return true;
  }
}

function isStandalonePwa(): boolean {
  try {
    return (
      window.matchMedia?.("(display-mode: standalone)").matches === true ||
      Boolean((navigator as { standalone?: boolean }).standalone)
    );
  } catch {
    return false;
  }
}

export function maybeSendSessionTelemetry(
  snapshot: WebTelemetrySnapshot,
  nowMs = Date.now()
): boolean {
  if (!telemetryEnabled()) return false;
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") {
    return false;
  }
  try {
    const prev = Number(localStorage.getItem(TELEMETRY_LAST_KEY) ?? "0");
    if (Number.isFinite(prev) && prev > 0 && nowMs - prev < THROTTLE_MS) {
      return false;
    }
    const payload = {
      app: "web",
      v: "web",
      ev: "session",
      linkOn: snapshot.linkOn,
      linkConn: snapshot.linkConn,
      sync: snapshot.sync,
      pwa: isStandalonePwa(),
      chars: Math.max(0, Math.round(snapshot.chars)),
      theme: snapshot.theme.slice(0, 16),
    };
    const blob = new Blob([JSON.stringify(payload)], { type: "text/plain;charset=UTF-8" });
    const sent = navigator.sendBeacon(TELEMETRY_ENDPOINT, blob);
    if (sent) localStorage.setItem(TELEMETRY_LAST_KEY, String(nowMs));
    return sent;
  } catch {
    return false;
  }
}
