// Server-push display + tap → deep link. Service-worker scope only; keep this
// file dependency-free. The push payload is
// { title, body, tag, url?, task?, chars?, slot? }: url/task/chars ride
// through notification.data so the click handler below deep-links exactly
// like the Phase-0 local cards (same collapse tag, same re-buzz, same
// auto-dismiss — server cards must be indistinguishable from local ones or
// the two lanes can't stay "never stacked"). `slot` is the event hour the
// worker stamped (epoch-hour, the same value the local fire stamps); it also
// rides into notification.data so this handler can tell a same-slot duplicate
// from a new hour (see the seam dedup in the push listener).
// The page side (useReminderDeepLink) resolves the character, scrolls to
// the row, and flashes it; here we only deliver it there: focus an open
// app window (navigating it to the link) or open a fresh one.
// NOTE: iOS PWA tap-through is best-effort — clients.openWindow/navigate
// support there is unreliable, and the tap may just foreground the app.

(function () {
/** notification.data.slot as a number, or null when absent/foreign. */
function slotOfCard(n) {
  const v = n && n.data ? n.data.slot : undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  // Defensive: a platform that stringifies data must still match its own card.
  if (typeof v === "string" && v !== "") {
    const num = Number(v);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/** The tracker's own windows. MabiRoutine Link's pages share this origin under
 *  /link: one of them must neither hold a card back nor be taken over by a tap. */
async function trackerWindows() {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return all.filter((c) => {
    try {
      return !/^\/link(\/|$)/.test(new URL(c.url).pathname);
    } catch {
      return true;
    }
  });
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const title = payload.title || "MabiRoutine";
  const slot = typeof payload.slot === "number" && Number.isFinite(payload.slot) ? payload.slot : null;
  const options = {
    body: payload.body || "",
    tag: payload.tag || "mabi-push",
    renotify: true,
    requireInteraction: false,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: {
      url: payload.url,
      task: payload.task,
      chars: payload.chars,
      ...(slot === null ? {} : { slot }),
    },
  };
  event.waitUntil(
    (async () => {
      // Visibility split (with the page-side guard in fireHourlyReminder):
      // a visible client means the local lane fires with live done-state,
      // so the server card stands down — no double buzz, fresher body.
      // Suppress ONLY on a positive "visible" (missing property → show):
      // delivery is guaranteed, dedup is opportunistic. Background/closed
      // clients still get the card.
      try {
        const all = await trackerWindows();
        if (all.some((c) => c.visibilityState === "visible")) return;
      } catch {
        // matchAll failed: show rather than risk silence.
      }
      // Seam re-alert suppression (2026-10-14): the local timer fires at
      // :00:00 and the CF cron tick lands ~:01, so the same slot's card can
      // already be on screen (normally the local one). Same tag + same slot
      // → replace it silently; a card from the PREVIOUS slot still buzzes
      // (an undismissed card must not eat the next hour's alert), and a
      // missing stamp on either side (old worker, other lanes) also buzzes.
      // Fail-open on any error: a failed lookup must never cost the alert.
      if (slot !== null) {
        try {
          const cards = await self.registration.getNotifications({ tag: options.tag });
          if (cards.some((n) => slotOfCard(n) === slot)) options.renotify = false;
        } catch {
          // lookup failed: re-alert rather than risk a silent replace
        }
      }
      await self.registration.showNotification(title, options);
    })()
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = new URL(data.url || "/", self.location.origin);
  if (data.task) url.searchParams.set("task", data.task);
  if (data.chars) url.searchParams.set("chars", data.chars);
  const target = url.toString();
  event.waitUntil(
    (async () => {
      const all = await trackerWindows();
      // Two delivery channels: URL params cover fresh loads (navigate /
      // openWindow reload the page, whose mount hook consumes them), and a
      // posted message covers an already-open window that only gets focused
      // — no params ever land there, so without this the tap silently does
      // nothing (the usual desktop case: the site sits open in a tab).
      const msg = { type: "mabi-reminder-tap", task: data.task || null, chars: data.chars || null };
      const tell = (c) => {
        try {
          const r = c.postMessage(msg);
          if (r && typeof r.catch === "function") r.catch(() => {});
        } catch {
          // older client without postMessage: params or nothing
        }
      };
      for (const c of all) tell(c);
      for (const c of all) {
        if ("focus" in c) {
          try {
            if ("navigate" in c) await c.navigate(target);
          } catch {
            // navigate unsupported or blocked: focus + the message above
          }
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    })()
  );
});
})();
