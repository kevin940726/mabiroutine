import { useEffect, useReducer, useRef, useState } from "react";
import { useAppStore } from "@/store/useAppStore";
import { useGrabCounter, type CounterWrites } from "@/hooks/useGrabCounter";
import type { Task, TaskSection } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { confirmRemoveTask, confirmReenableReminder, confirmSubscribeReminder } from "@/components/ConfirmDialog";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/useIsMobile";
import { EyeOff, Eye, MoreHorizontal, Trash2, Pencil, GripVertical, Bell, BellRing } from "lucide-react";
import { isEligibleReminderId, reminderPermission, requestReminderPermission, waitForReminderGrant } from "@/lib/hourlyReminders";
import { isServerPushMode, isIOSWithoutPWA, reconcileServerPush, refreshServerRoster, serverPushOn, subscribeServerPush, unsubscribeServerPush } from "@/lib/serverPush";
import { PURPLE_HOLE_ID, formatTaipei, purpleLive } from "@/lib/purpleHole";
import { BLACK_HOLE_DAILY_ID, BLACK_HOLE_ID, BLACK_HOLE_WEEK_MAX, blackHoleDec, blackHolePairForResolved, blackHoleState, blackHoleTap } from "@/lib/blackHole";
import { formatCountdown } from "@/lib/reset";
import { celebrateAfterWrite, controlPoint } from "@/lib/confetti";
import { useNow } from "@/hooks/useNow";
import { SchedulePopover } from "@/components/SchedulePopover";
import { EventTag, WeekendTag } from "@/components/Tags";
import { ArtImg } from "@/components/ArtImg";
import { NPC_PLACEHOLDER_SRC, npcIconPath } from "@/lib/npcIcon";

/**
 * Purple-hole spawn badges, live: a 1s ticker recomputes countdown text, so
 * the row crosses spawn/fresh/stale boundaries with no refresh. Exact
 * datetimes live in the calendar popover — the row answers "how long until".
 */
function ScheduleBadges() {
  const now = useNow(1000);
  const live = purpleLive(now);
  if (!live) return null;
  // Fresh spawn (within 15 min): the window is happening now.
  if (live.kind === "live") {
    return (
      <span className="text-xs whitespace-nowrap shrink-0 font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
        進行中 {formatCountdown(live.endsMs - now)}
      </span>
    );
  }
  const next = (
    <Tooltip content={formatTaipei(live.nextMs)}>
      <span className="text-xs whitespace-nowrap shrink-0 font-medium tabular-nums text-violet-600 dark:text-violet-400">
        下次 {formatCountdown(live.nextMs - now)}
      </span>
    </Tooltip>
  );
  if (live.kind === "upcoming") return next;
  // Static timestamp: a ticking elapsed clock here felt noisy, and 上次
  // pairs with 下次.
  return (
    <>
      <span className="text-xs whitespace-nowrap shrink-0 text-muted-foreground">
        上次 {formatTaipei(live.pastMs)}
      </span>
      {next}
    </>
  );
}
import { PermissionCoachMark, type CoachMarkKind } from "@/components/PermissionCoachMark";
import { Tooltip } from "@/components/ui/tooltip";
import { MaterialHoverCard } from "@/components/MaterialHoverCard";
import { Cost } from "@/components/shop/Cost";
import { dealTimes, displayName, limitDisplay, parseItemQty, scrollTarget } from "@/lib/materials";
import { capGold } from "@/lib/shops";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toastAction } from "@/sync/session";
import { ROW_SHELL_DESKTOP, ROW_SHELL_MOBILE, TICKER_BOX_DESKTOP, TICKER_BOX_MOBILE, PFP_DESKTOP, PFP_MOBILE, PFP_BUTTON, META_NPC, META_TOWN, META_LIMIT, META_COST } from "@/components/rowStyle";
import { useTapGate } from "@/hooks/useTapGate";

/**
 * Hide with an undo toast (user feedback 2026-09-21: the eye sits next to
 * the tile and a mis-tap used to cost a scroll to 已隱藏項目 to recover).
 * Only the hide direction toasts — unhiding happens where the user already
 * is. The toggle reads render-time isHidden, so rapid taps can't invert it.
 */
function hideWithUndo(task: Task, isHidden: boolean): () => void {
  return () => {
    useAppStore.getState().toggleHidden(task.id);
    if (!isHidden) {
      const id = task.id;
      toastAction(`已隱藏「${task.name}」`, "復原", () => useAppStore.getState().toggleHidden(id));
    }
  };
}

type Props = {
  task: Task;
  value: boolean | number | undefined;
  isAccount: boolean;
  onEdit?: () => void;
  /** Replace the leading portrait on a trade row (the merchant's `/npc/` face on
   *  mobile's title line and desktop's leading cluster). Passing a node means the
   *  caller owns that slot entirely.
   *
   *  SIZE IT WITH THE SAME BOX the face occupies, or the row's height moves — but use
   *  `ITEM_ART_MOBILE` / `ITEM_ART_DESKTOP` from `rowStyle.ts`, NOT `PFP_*`. The PFP
   *  constants carry `rounded-full` and `object-cover`, so sharing them made item art
   *  render as a cropped circle in the tracker while the same art was a rounded square
   *  in the shop grid: one shared string, two shapes.
   *
   *  Added for the grouped pinned rows: inside an NPC's group the parent already
   *  names the merchant, so the child's face is redundant and shows the ITEM
   *  instead. A lone pin, and every other trade row, passes nothing and keeps the
   *  face — the merchant is news there. */
  portrait?: React.ReactNode;
  /** Drop the `npc · town` run from a trade row's meta line, keeping the limit.
   *
   *  The same reasoning as `portrait`: inside a group the parent already names the
   *  merchant AND its town (`特蕾西 · 杜加德走廊`), so every child repeating `特蕾西 ·
   *  杜加德走廊` says one thing twice across two rows — measured on a 2-pin group,
   *  4 identical merchant-and-town pairs. The child keeps the facts the parent does
   *  NOT carry: its own item, its own limit, its own cost.
   *
   *  Only correct when the caller has already shown the merchant: a lone pin and
   *  every row in the main list keep the run. */
  merchantless?: boolean;
  /** Deep-link this row's portrait to the shop: called with the merchant and the
   *  row's pin id. Rendered as a button around the face on trade rows that show
   *  one; rows without a face (custom rows, the icon fallback) get no button.
   *
   *  A caller-passed `portrait` node is exempt: the caller owns that slot
   *  entirely, clicks included (PinnedGroups wraps its item art itself). */
  onViewInShop?: (npc: string, town: string | undefined, pinIds: string[]) => void;
};

export function TaskRow(props: Props) {
  const isMobile = useIsMobile();
  return isMobile ? <TaskRowMobile {...props} /> : <TaskRowDesktop {...props} />;
}

/**
 * Event reminder toggle. Permission is requested from this tap — the only
 * user gesture browsers accept. Both lanes stay armed per bell (local entry
 * + server subscription; visibility decides who fires), so the two backends
 * can't double-card. The permission machinery is identical across lanes;
 * only the subscribe end differs (hourly names names via opt-in linkage,
 * purple names zones).
 */
export type ReminderLane = "hourly" | "purple";

const PURPLE_SOFT_ASK =
  "出沒前 15 分鐘提醒一次，App 沒開就不會響。時間是預測值，僅供參考。設定只留在這台裝置，隨時點鈴鐺就能取消。按下訂閱後，瀏覽器會再確認一次（Chrome 的提示在左上角），請選允許。";

// Server-mode soft-ask: App-closed delivery + the linkage disclosure (the
// opt-in moment for D1a — tapping 訂閱 after reading this is the consent)
// + deletion assurance. Replaces the default copy, whose "App 沒開就不會響"
// would lie here.
const SERVER_SOFT_ASK =
  "整點推播到這台裝置，App 沒開也會響。若有同步連結，卡片會顯示未完成角色的名字（提醒時只讀取當日結界狀態）；沒有連結就是通用提醒。取消訂閱會同時刪除伺服器上的資料。按下訂閱後，瀏覽器會再確認一次，請選允許。";

// Server-mode soft-ask for the purple lane: App-closed delivery, no linkage
// (cards name zones, never people), deletion assurance. Replaces the default
// copy, whose "App 沒開就不會響" would lie here.
const PURPLE_SERVER_SOFT_ASK =
  "出沒前最多 15 分鐘推播到這台裝置，App 沒開也會響（App 開著是準 15 分鐘；沒開時伺服器每分鐘檢查一次）。時間是預測值，僅供參考。取消訂閱會同時刪除伺服器上的資料。按下訂閱後，瀏覽器會再確認一次，請選允許。";

function useReminderToggle(taskId: string, taskName: string, lane: ReminderLane) {
  const hourlyOn = useAppStore((s) => (s.hourlyReminders ?? []).includes(taskId));
  const purpleOn = useAppStore((s) => (s.purpleHoleReminders ?? []).includes(taskId));
  const toggleHourly = useAppStore((s) => s.toggleHourlyReminder);
  const togglePurple = useAppStore((s) => s.togglePurpleReminder);
  // Server mode per lane (always on): the bell reads the device endpoint map.
  // Both lanes stay armed — visibility decides who fires (visible → local
  // with live done-state, hidden → server), so the two never stack without
  // deleting anything (replaces the D6 heal).
  const serverMode = isServerPushMode(lane);
  // The endpoint map is localStorage, not reactive — bump to re-render it
  // (also used by the permission listener below).
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const laneOn = lane === "purple" ? purpleOn : hourlyOn;
  // The bell reports what will actually fire, not merely what is registered.
  // A server-capable device is "subscribed" only while the endpoint claim
  // exists, so reconcileServerPush (a dead/missing live subscription clears
  // the claim) can still turn the bell off. The local lane alone only counts
  // where a server lane is impossible (the SW-less fallback) — it must not
  // mask a broken server subscription. A revoked permission delivers nothing,
  // so it reads off too; tapping then routes to the re-enable guidance
  // (onToggle's `!on` path), never a silent unsubscribe.
  const serverCapable = typeof navigator !== "undefined" && "serviceWorker" in navigator;
  const subscribed = serverMode ? serverPushOn(taskId, lane) || (laneOn && !serverCapable) : laneOn;
  const perm = reminderPermission();
  const on = subscribed && perm === "granted";
  // Subscribed while the browser blocks it: distinct copy so "off" doesn't
  // read as "never subscribed".
  const blocked = subscribed && perm === "denied";
  const toggle = lane === "purple" ? togglePurple : toggleHourly;
  const [coach, setCoach] = useState<CoachMarkKind | null>(null);
  const waiterRef = useRef<AbortController | null>(null);
  // Row unmount (filter/hide/reorder) mid-wait must not leave the 120s poll
  // + permission listener running until timeout.
  useEffect(() => () => waiterRef.current?.abort(), []);
  // Server-mode mount reconciliation: drop map claims whose live
  // subscription is gone (the fanout couldn't reach them anyway). Local
  // entries are KEPT — visibility split, not deletion, prevents doubles.
  useEffect(() => {
    if (!serverMode) return;
    void reconcileServerPush(taskId, lane).then((changed) => {
      if (changed) bump();
      // Healthy claims refresh the roster snapshot (renames / new chars)
      // and pick up a session linked after subscribing — silent by design,
      // the soft-ask already disclosed both. Hourly only: the purple lane
      // is unlinked, there is nothing to refresh.
      else if (lane === "hourly" && serverPushOn(taskId, lane)) void refreshServerRoster(taskId);
    });
  }, [serverMode, taskId, lane]);
  // Permission is not reactive: re-render when the browser setting flips (site
  // settings, address-bar chip) so the bell can't keep claiming "on" after a
  // revoke — or stay off after a grant. Silently no-ops where the Permissions
  // API lacks the notifications descriptor.
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.permissions?.query) return;
    let status: PermissionStatus | null = null;
    let alive = true;
    navigator.permissions
      .query({ name: "notifications" as PermissionName })
      .then((s) => {
        if (!alive) return;
        status = s;
        s.onchange = () => bump();
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (status) status.onchange = null;
    };
  }, []);
  // Idempotent: the permission watcher and the direct path can both land.
  const subscribe = () => {
    const s = useAppStore.getState();
    if (lane === "purple") {
      if (!(s.purpleHoleReminders ?? []).includes(taskId)) s.togglePurpleReminder(taskId);
    } else {
      if (!(s.hourlyReminders ?? []).includes(taskId)) s.toggleHourlyReminder(taskId);
    }
  };
  // Server subscribe end: device sub + registry POST (rolls back on POST
  // failure), then arm the local lane too + re-render. Both lanes stay
  // armed (visibility decides who fires); failures leave the bell off,
  // never half-subscribed. Alerts stay plain-worded like the rest of
  // this flow.
  const finalizeServerSubscribe = async (): Promise<void> => {
    const armLocal = () => {
      const s = useAppStore.getState();
      if (lane === "purple") {
        if (!(s.purpleHoleReminders ?? []).includes(taskId)) s.togglePurpleReminder(taskId);
      } else {
        if (!(s.hourlyReminders ?? []).includes(taskId)) s.toggleHourlyReminder(taskId);
      }
    };
    const r = await subscribeServerPush(taskId, lane);
    if (r === "ok") {
      armLocal();
      bump();
    } else if (r === "need-sw") {
      // No Service Worker here (dev preview, SW-less browsers): the server
      // lane is unreachable, but the local timer works fine — arm it instead
      // of leaving the user with nothing. The bell still reads the server
      // map (off), so a re-tap is a harmless no-op re-arm.
      armLocal();
      bump();
    } else {
      alert("訂閱失敗，請再試一次。");
    }
  };
  // Dismissing the coach mark means "leave me alone": stop the watcher so
  // nothing subscribes behind the user's back.
  const dismissCoach = () => {
    waiterRef.current?.abort();
    setCoach(null);
  };
  // Arm a fresh watcher (aborting any orphan first: a rapid re-tap must not
  // leave one whose grant-subscribe fires after the user asked to be alone).
  // Resolves true when the grant lands (already subscribed by then).
  const armWatcher = () => {
    waiterRef.current?.abort();
    const waiter = new AbortController();
    waiterRef.current = waiter;
    const watch = waitForReminderGrant(120_000, waiter.signal).then((granted) => {
      if (granted) {
        if (serverMode) void finalizeServerSubscribe();
        else subscribe();
      }
      return granted;
    });
    return { waiter, watch };
  };
  // Denied with no prompt to show: point at the settings path, then keep
  // retrying silently. The dialog is single-button (關閉 = "got it"), so
  // there is no explicit "later" to honor — the waiting pill (dismissible
  // via X, which aborts) is the only opt-out, and flipping the switch in
  // settings auto-completes.
  const guideReenable = async (waiter: AbortController, watch: Promise<boolean>) => {
    const choice = await confirmReenableReminder();
    if (choice === "unsubscribed") {
      // The dialog's secondary action. Permission is denied, so the bell reads
      // off and the ordinary unsubscribe path is unreachable — this is the one
      // way left to delete the server row (docs promise bell-off deletes all).
      waiter.abort();
      await unsubscribeServerPush(taskId, lane);
      const s = useAppStore.getState();
      if (lane === "purple") {
        if ((s.purpleHoleReminders ?? []).includes(taskId)) s.togglePurpleReminder(taskId);
      } else {
        if ((s.hourlyReminders ?? []).includes(taskId)) s.toggleHourlyReminder(taskId);
      }
      bump();
      return;
    }
    if (reminderPermission() === "granted") {
      if (serverMode) await finalizeServerSubscribe();
      else subscribe();
      waiter.abort();
      return;
    }
    setCoach("waiting");
    await watch;
    setCoach(null);
  };
  const onToggle = async () => {
    if (on) {
      if (serverMode) {
        await unsubscribeServerPush(taskId, lane);
        // Symmetric with subscribe: both lanes disarm, or the orphan local
        // timer keeps firing after the bell goes off.
        const s = useAppStore.getState();
        if (lane === "purple") {
          if ((s.purpleHoleReminders ?? []).includes(taskId)) s.togglePurpleReminder(taskId);
        } else {
          if ((s.hourlyReminders ?? []).includes(taskId)) s.toggleHourlyReminder(taskId);
        }
        bump();
        return;
      }
      toggle(taskId);
      return;
    }
    // iOS Safari tabs (not installed) can never subscribe — no native prompt,
    // no settings switch. Say so up front instead of failing into retries.
    if (serverMode && isIOSWithoutPWA()) {
      alert("iOS 的推播只能從主畫面的 App 使用：先用分享 → 加入主畫面安裝，再從主畫面開啟本站點鈴鐺訂閱。");
      return;
    }
    const perm = reminderPermission();
    if (perm === "unsupported") {
      alert("此瀏覽器不支援系統通知，無法使用開場提醒。");
      return;
    }
    if (perm === "granted") {
      // Already allowed: one tap subscribes, no dialogs at all.
      if (serverMode) {
        await finalizeServerSubscribe();
        return;
      }
      subscribe();
      return;
    }
    // Arm BEFORE prompting: if the grant lands via browser UI (the Chrome
    // address-bar chip, site settings) instead of our prompt, subscribing
    // completes on its own — no reload, no second bell tap, no re-confirm.
    const { waiter, watch } = armWatcher();
    if (perm === "denied") {
      // No prompt will ever show again: say exactly where the switch is.
      await guideReenable(waiter, watch);
      return;
    }
    // Soft-ask before the browser prompt: cold prompts get reflex-denied.
    // The dialog tap keeps the user gesture alive for requestPermission.
    const softAsk =
      lane === "purple"
        ? serverMode
          ? PURPLE_SERVER_SOFT_ASK
          : PURPLE_SOFT_ASK
        : serverMode
          ? SERVER_SOFT_ASK
          : undefined;
    if (!(await confirmSubscribeReminder(taskName, softAsk))) {
      waiter.abort();
      await watch;
      return;
    }
    // Coach mark while the native prompt is live: dimmed page + "look up"
    // card, both pointer-transparent so the Allow tap always lands.
    setCoach("prompt");
    const p = await requestReminderPermission();
    setCoach(null);
    if (p === "granted") {
      if (serverMode) await finalizeServerSubscribe();
      else subscribe();
      waiter.abort();
    } else if (p === "denied") {
      await guideReenable(waiter, watch);
    } else {
      // dismissed prompt (stays "default"): the chip is the likely story.
      // A quiet pill replaces the old blocking alert; the watcher finishes
      // the job if they allow from browser UI.
      setCoach("waiting");
      const granted = await watch;
      setCoach(null);
      if (!granted && reminderPermission() === "denied") {
        // Flipped to denied while waiting (chip Block / settings): the pill
        // vanishing with no word is the dead end — route to guidance with a
        // fresh watcher instead.
        const re = armWatcher();
        await guideReenable(re.waiter, re.watch);
      }
      // timeout (still "default"): nothing to say, stay unsubscribed
    }
  };
  return { on, blocked, onToggle, coach, dismissCoach };
}

function ReminderBell({ taskId, taskName, lane, className }: { taskId: string; taskName: string; lane: ReminderLane; className?: string }) {
  const { on, blocked, onToggle, coach, dismissCoach } = useReminderToggle(taskId, taskName, lane);
  const noun = lane === "purple" ? "出沒提醒" : "開場提醒";
  const tooltip = blocked ? "通知已被瀏覽器停用，點一下重新開啟" : on ? "取消訂閱通知" : "訂閱通知";
  const label = blocked
    ? `重新開啟${noun}（通知已被瀏覽器停用）：${taskName}`
    : `${on ? "取消" : "訂閱"}${noun}：${taskName}`;
  return (
    <>
      <Tooltip content={tooltip}>
        <button
          onClick={() => void onToggle()}
          // Ring, not just bg: the row itself hovers to bg-accent, so a
          // bg-only hover would be invisible against it. Solid ring + text
          // shift read on both card and hovered-row backgrounds (and stay
          // stable under Chrome forced-dark: no blur, translucency, or fade).
          className={className ?? "h-6 w-6 grid place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground hover:ring-1 hover:ring-ring"}
          aria-label={label}
          aria-pressed={on}
        >
          {on ? <BellRing className="h-3.5 w-3.5 text-amber-500" /> : <Bell className="h-3.5 w-3.5" />}
        </button>
      </Tooltip>
      {coach && <PermissionCoachMark kind={coach} taskName={taskName} onClose={dismissCoach} />}
    </>
  );
}

/** Whole-deal multiplier for a tracker barter row's hover card (twin leg's
 *  limit.times, else the row limit string, else 1). */
function barterTimes(task: Task): number {
  const get = parseItemQty(task.barterMeta?.get ?? "");
  return dealTimes(task.npc ?? "", get.name, get.qty, task.barterMeta?.limit, task.town);
}

function ShopPrice({ meta, cap }: { meta: Task["shopMeta"]; cap?: number }) {
  if (!meta) return null;
  const total = cap != null ? capGold(meta, cap) : null;
  return (
    <>
      <Cost currency={meta.costCurrency} amount={meta.costAmount ?? null} />
      {total != null && (
        <>
          <span className="mx-1.5 text-muted-foreground">·</span>
          <span className="mr-1.5 text-muted-foreground">共</span>
          <Cost currency="gold" amount={total} />
        </>
      )}
    </>
  );
}

/**
 * 黑色坑洞 wiring for one row. The stored pair (the weekly bank used + today's
 * daily used) is not the tile's axis: the tile shows the game's combined
 * attempts left as its big number and the week's `resolved / 14` as its fill,
 * and the drag writes a resolved value. Every write therefore goes through the
 * one store action that rewrites both rows, and the 30s tick is what rolls the
 * fill at 06:00 while the app sits open.
 *
 * Called for every row (hooks rule); only the black-hole id builds anything.
 */
function useBlackHole(taskId: string, value: boolean | number | undefined, isAccount: boolean) {
  const nowMs = useNow(30_000);
  const daily = useAppStore((s) => s.getActiveChar()?.taskValues[BLACK_HOLE_DAILY_ID]);
  const writeBlackHole = useAppStore((s) => s.writeBlackHole);
  const state = taskId === BLACK_HOLE_ID ? blackHoleState(value, daily, new Date(nowMs)) : null;
  // Live reads at gesture time: a sync pull between render and tap must not
  // make the tap write a pair built from a stale half (the goal tiles' rule).
  // checkResets first: a gesture can land in the minutes between a 06:00 reset
  // and the next prune (5-min repoll / focus), and a pair built from the
  // previous cycle's halves would re-stamp them into the new cycle.
  const charNow = () => {
    useAppStore.getState().checkResets();
    return useAppStore.getState().getActiveChar();
  };
  const writes: CounterWrites | null = state
    ? {
        set: (v) => {
          const c = charNow();
          writeBlackHole(blackHolePairForResolved(v, c?.taskValues[BLACK_HOLE_DAILY_ID], new Date()), isAccount);
        },
        inc: () => {
          const c = charNow();
          const p = blackHoleTap(c?.taskValues[BLACK_HOLE_ID], c?.taskValues[BLACK_HOLE_DAILY_ID]);
          if (p) writeBlackHole(p, isAccount);
        },
        dec: () => {
          const c = charNow();
          const p = blackHoleDec(c?.taskValues[BLACK_HOLE_ID], c?.taskValues[BLACK_HOLE_DAILY_ID]);
          if (p) writeBlackHole(p, isAccount);
        },
        done: state.done,
        clamp: (v) => Math.max(state.resolvedMin, Math.min(state.resolvedMax, v)),
      }
    : null;
  return { state, writes, writeBlackHole };
}

function TaskRowMobile({ task, value, isAccount, onEdit, portrait, merchantless, onViewInShop }: Props) {
  const toggleCheck = useAppStore((s) => s.toggleCheck);
  const removeCustom = useAppStore((s) => s.removeCustomTask);
  const isHidden = useAppStore((s) => s.isTaskHidden(task.id));
  const onHide = hideWithUndo(task, isHidden);
  const gate = useTapGate();
  const hideScope = task.section === "account" ? "（所有角色共用）" : task.serverShared === true ? "（伺服器共用）" : "";

  const isCheck = task.type === "check";
  const checked = isCheck ? Boolean(value) : false;
  const count = !isCheck ? (typeof value === "number" ? value : value === true ? 1 : 0) : 0;
  // 黑色坑洞's progress is derived (bank + elapsed dailies + today), not the
  // stored bank; every other row keeps its raw value/max rule.
  const { state: blackHole, writes: blackHoleWrites, writeBlackHole } = useBlackHole(task.id, value, isAccount);
  // A counter with no max is unbounded: done at >= 1 (its tile never shows a ✓).
  const isDone = isCheck ? checked : blackHole ? blackHole.done : count >= (task.max ?? 1);

  const isCustom = task.source === "custom";
  const isBarter = task.source === "barter";
  const isShop = task.source === "shop";
  const scroll = isShop ? scrollTarget(task.shopMeta?.rawName ?? task.name) : null;
  // Both are NPC trades: portrait, town, limit counter. They differ in what the
  // body can say — a barter row has a give → get chain, a shop row has a price.
  const isTrade = isBarter || isShop;
  // Event-reminder bell: only eligible tasks (today just 不祥的召喚結界).
  const reminderEligible = isEligibleReminderId(task.id);
  // Purple lane (timetable + 15-min-early bell): purple-hole only, on spawn
  // days. Same gate shape, separate subscription list.
  const scheduleEligible = task.id === PURPLE_HOLE_ID;
  const purpleReminderEligible = scheduleEligible;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const style: React.CSSProperties = { transform: CSS.Transform.toString(transform), transition };
  const [npcImgError, setNpcImgError] = useState(false);
  const showNpc = isTrade && task.npc && !npcImgError;
  const getRes = isBarter ? (task.barterMeta?.get ?? "").replace(/ ×\d+$/, "") : "";
  // A barter row hides the yield in the title because the hover card spells out
  // "give → get". A shop row has no such card, so the quantity stays visible.
  const tradeTitle = displayName(isBarter ? getRes : task.name);

  // No ellipsis: the title wraps to as many lines as the name needs.
  // The title's chips, built once: the same array decides what renders and
  // whether the float that carries them exists (the two drifting apart would
  // silently drop a chip).
  const chip = "rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap shrink-0";
  const chips = (
    isTrade
      ? [
          isBarter && task.priority === "must" ? <span key="must" className={cn(chip, "bg-red-100 text-red-700 dark:bg-red-900/30")}>必換</span> : null,
          task.serverShared === true ? <span key="shared" className={cn(chip, "bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300")}>伺服器</span> : null,
          task.endTime ? <EventTag key="event" endTime={task.endTime} /> : null,
        ]
      : [
          task.priority === "must" ? <span key="must" className={cn(chip, "bg-red-100 text-red-700 dark:bg-red-900/30")}>必做</span> : null,
          task.source === "custom" ? <span key="custom" className={cn(chip, "bg-blue-100 text-blue-700 dark:bg-blue-900/30")}>自訂</span> : null,
          task.weekendOnly ? <WeekendTag key="weekend" /> : null,
          task.endTime ? <EventTag key="event" endTime={task.endTime} /> : null,
        ]
  ).filter((c) => c !== null);

  const title = isTrade ? (
    <div>
      <div className="flex items-start gap-1.5 text-sm font-bold text-primary">
        {/* The icon lives in the name's box — as a flex sibling it could be
            stranded on a line of its own — and the 28px spacer indents line 1
            past it; wrapped lines start at the box's left edge, with the icon. */}
        <span className="relative min-w-0 grow break-words">
          <span className="inline-block w-7" aria-hidden />
          <span className="absolute left-0 top-0 grid h-5 w-5 place-items-center">
            {portrait ? (
              portrait
            ) : showNpc ? (
              task.npc && onViewInShop ? (
                <button
                  type="button"
                  onClick={() => onViewInShop(task.npc!, task.town, [task.id])}
                  aria-label={`在商店查看${tradeTitle}`}
                  title={`在商店查看${tradeTitle}`}
                  className={cn(PFP_BUTTON, "rounded-full")}
                >
                  <img
                    src={`/npc/${encodeURIComponent(task.npc!)}.webp`}
                    alt=""
                    aria-hidden
                    loading="lazy"
                    onError={() => setNpcImgError(true)}
                    className={PFP_MOBILE}
                  />
                </button>
              ) : (
                <img
                  src={`/npc/${encodeURIComponent(task.npc!)}.webp`}
                  alt=""
                  aria-hidden
                  loading="lazy"
                  onError={() => setNpcImgError(true)}
                  className={PFP_MOBILE}
                />
              )
            ) : (
              <span aria-hidden>{task.icon}</span>
            )}
          </span>
          {tradeTitle}
          {/* Badges ride the text as a right float: they sit at the right edge of
              the line the name ends on and never narrow the lines above, so a
              wrapped title keeps line 1 at full width. `w-max` pins the float to
              the chips' own width. */}
          {chips.length > 0 && (
            <span className="float-right ml-1.5 mt-px w-max flex items-center gap-1">{chips}</span>
          )}
        </span>
      </div>
    </div>
  ) : (
    <div>
      <div className="flex items-start gap-1.5 text-sm font-medium">
        <span className="relative min-w-0 grow break-words">
          <span className="inline-block w-7" aria-hidden />
          <span className="absolute left-0 top-0 grid h-5 w-5 place-items-center" aria-hidden>{task.icon}</span>
          {task.name}
          {/* Same rule as the trade line: a right float after the name, at the
              right edge of the line it ends on. */}
          {chips.length > 0 && (
            <span className="float-right ml-1.5 mt-px w-max flex items-center gap-1">{chips}</span>
          )}
        </span>
        {reminderEligible && <ReminderBell lane="hourly" taskId={task.id} taskName={task.name} />}
        {purpleReminderEligible && <ReminderBell lane="purple" taskId={task.id} taskName={task.name} />}
      </div>
      {scheduleEligible && (
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
          <ScheduleBadges />
          <SchedulePopover taskName={task.name} />
        </div>
      )}
    </div>
  );

  const body = isBarter ? (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5 break-words">
        {!merchantless && (
          <>
            <span className={cn(META_NPC, "truncate")}>{task.npc}</span>
            <span className={cn(META_TOWN, "truncate")}>· {task.town}</span>
          </>
        )}
        {/* In a group the merchant line is gone, so the cost and the cap share one
            line: the child states its own facts (item, cost, cap) in two lines total
            instead of spending a line on the cap alone. The cost leads and the cap is
            pushed to the right edge, matching the row above: content first, the
            constraint trailing. */}
        {merchantless && (
          <span className={cn(META_COST)}>
            <MaterialHoverCard
              give={task.barterMeta?.give ?? ""}
              get={task.barterMeta?.get ?? ""}
              terse
              getless
              times={barterTimes(task)}
            />
          </span>
        )}
        {task.barterMeta?.limit ? <span className={cn(META_LIMIT, "ml-auto")}>{limitDisplay(task.barterMeta.limit)}</span> : null}
      </div>
      {!merchantless && (
        <div className={cn("mt-0.5 break-words", META_COST)}>
          <MaterialHoverCard
            give={task.barterMeta?.give ?? ""}
            get={task.barterMeta?.get ?? ""}
            terse
            getless
            times={barterTimes(task)}
          />
        </div>
      )}
      {task.notes && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1 italic break-words">📝 {task.notes}</p>}
    </div>
  ) : isShop ? (
    // A gold purchase has no material chain, but a scroll's target does; the
    // target line below carries the card.
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5 break-words">
        {!merchantless && (
          <>
            <span className={cn(META_NPC, "truncate")}>{task.npc}</span>
            <span className={cn(META_TOWN, "truncate")}>· {task.town}</span>
          </>
        )}
        {/* Same as the barter branch: in a group the price leads and the cap trails.
            A scroll row moves both into the target line below. */}
        {merchantless && !scroll && task.shopMeta && (
          <span className={cn(META_COST)}>
            <ShopPrice meta={task.shopMeta} cap={task.max} />
          </span>
        )}
        {!scroll && task.shopMeta?.limit ? <span className={cn(META_LIMIT, "ml-auto")}>{limitDisplay(task.shopMeta.limit)}</span> : null}
      </div>
      {!merchantless && !scroll && task.shopMeta && (
        <div className={cn("mt-0.5 break-words", META_COST)}>
          <ShopPrice meta={task.shopMeta} cap={task.max} />
        </div>
      )}
      {scroll && (
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span className="min-w-0 truncate text-muted-foreground">
            {scroll.kind === "area" ? "區域：" : "委託："}
            {scroll.kind === "area" ? scroll.target : (
              <MaterialHoverCard give={scroll.target} get="" terse getless />
            )}
          </span>
          {task.shopMeta && (
            <span className="shrink-0 opacity-60">
              <ShopPrice meta={task.shopMeta} />
            </span>
          )}
          {task.shopMeta?.limit ? <span className={cn(META_LIMIT, "ml-auto")}>{limitDisplay(task.shopMeta.limit)}</span> : null}
        </div>
      )}
      {task.notes && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1 italic break-words">📝 {task.notes}</p>}
    </div>
  ) : (
    <div className="min-w-0 flex-1">
      <p className="text-xs text-muted-foreground leading-snug break-words whitespace-pre-wrap">
        {task.desc || "\u00A0"}
      </p>
      {task.notes && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1 italic break-words">📝 {task.notes}</p>}
    </div>
  );

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-task-row="true"
      data-task-id={task.id}
      className={cn(
        // No background transition: Chrome's "Auto Dark Mode for Web Contents"
        // re-darkens every painted frame, so an animated translucent hover
        // strobes. Solid hover without transition is stable there.
        ROW_SHELL_MOBILE,
        isDone ? "bg-muted/50 border-muted" : "hover:bg-accent",
        isHidden ? "opacity-50" : "",
        // While dragging, this row must not hit-test: dnd-kit displaces the drag
        // source IN PLACE (shouldDisplaceDragSource), so the row stays in the
        // layout under the pointer and kept winning its own collisions — the
        // resolved target flickered back to the dragged row for a few frames
        // after every move before jumping to the next real row. No pointer
        // events means the rows beneath decide the target instead.
        isDragging ? "pointer-events-none" : ""
      )}
     >
      <div className="flex items-start gap-2">
        {/* Left rail: structural controls (eye/menu + grip) live here, far
            from the thumb-zone tile — same order as desktop. Eye rides top
            in flow; grip takes the rest and centers. The right
            column holds ONLY the progress tile now. */}
        <div className="flex w-7 shrink-0 flex-col items-center self-stretch pt-0.5">
          {isCustom ? (
            <RowMenu
              isHidden={isHidden}
              hideScope={hideScope}
              onEdit={onEdit}
              onToggleHidden={onHide}
              onRemove={() => {
                void confirmRemoveTask(task.name).then((ok) => {
                  if (ok) removeCustom(task.id);
                });
              }}
            />
          ) : (
            <button
              onClick={onHide}
              className="h-6 w-6 grid place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={`${isHidden ? "顯示" : "隱藏"}${hideScope}`}
            >
              {isHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
          )}
          <button {...attributes} {...listeners} className="cursor-grab opacity-40 hover:opacity-100 touch-none flex flex-1 items-center justify-center py-1" aria-label="drag">
            <GripVertical className="h-4 w-4" />
          </button>
        </div>
        <div className="min-w-0 flex-1">
          <div>{title}</div>
          <div className="mt-1">{body}</div>
        </div>
        {/* Tile owns the right column alone now — centered on the row height. */}
        <div className={TICKER_BOX_MOBILE}>
          {isCheck ? (
            <button
              className={cn(
                "h-11 w-11 rounded-xl border grid place-items-center transition-colors",
                checked ? "bg-emerald-600 border-emerald-600 text-white" : "bg-card hover:border-primary"
              )}
              {...gate.handlers}
              onClick={(e) => {
                if (!gate.ownsClick(e)) return;
                celebrateAfterWrite(task.section, controlPoint(e), () =>
                  task.id === BLACK_HOLE_DAILY_ID
                    ? writeBlackHole({ today: !checked }, isAccount)
                    : toggleCheck(task.id, isAccount)
                );
              }}
              aria-label={task.name}
              role="checkbox"
              aria-checked={checked}
            >
              <span className="text-lg leading-none">{checked ? "✓" : ""}</span>
            </button>
          ) : blackHole && blackHoleWrites ? (
            <CounterTileMobile
              taskId={task.id}
              count={blackHole.resolved}
              max={BLACK_HOLE_WEEK_MAX}
              isAccount={isAccount}
              section={task.section}
              blackHole={{ remaining: blackHole.remaining, writes: blackHoleWrites }}
            />
          ) : (
            <CounterTileMobile taskId={task.id} count={count} max={task.max} isAccount={isAccount} countdown={task.type === "countdown"} section={task.section} />
          )}
        </div>
      </div>
    </div>
  );
}

function RowMenu({ isHidden, hideScope, onEdit, onToggleHidden, onRemove }: {
  isHidden: boolean;
  hideScope?: string;
  onEdit?: () => void;
  onToggleHidden: () => void;
  onRemove: () => void;
}) {
  // Radix portal escapes the section Card's overflow-hidden; collision
  // handling flips the menu automatically near viewport edges. Also gains
  // outside-click / Escape dismiss over the old hand-rolled absolute menu.
  // Non-modal: a row menu must not scroll-lock the page beneath it.
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          className="h-7 w-7 grid place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="row actions"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-28">
        {onEdit && (
          <DropdownMenuItem onSelect={onEdit} className="text-xs">
            <Pencil className="h-3.5 w-3.5" />編輯
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onToggleHidden} className="text-xs">
          {isHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}{isHidden ? "顯示" : "隱藏"}{hideScope}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onRemove} className="text-xs text-destructive focus:text-destructive">
          <Trash2 className="h-3.5 w-3.5" />刪除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Tap tile for counters: tap = +1, full tile taps back to 0 (like unchecking),
// right-click / 550ms long-press = −1. Progress is the fill rising inside the tile.
// Tap tile for counters: tap = +1, full tile taps back to 0 (like unchecking),
// right-click = −1. Hold 0.3s → grab, drag vertically to adjust fast.
// Progress is the fill rising inside the tile.
function CounterTileMobile({ taskId, count, max, isAccount, countdown, section, blackHole }: {
  taskId: string;
  count: number;
  /** absent = unbounded: bare count, no ✓ */
  max?: number;
  isAccount: boolean;
  countdown?: boolean;
  section: TaskSection;
  /** 黑色坑洞: `count` is the derived week progress (0..14) and the big number
   *  is the game's combined attempts left (0..8). */
  blackHole?: { remaining: number; writes: CounterWrites };
}) {
  const { grabbed, coach, wrapRef, handlers } = useGrabCounter(taskId, count, max ?? 0, isAccount, section, blackHole?.writes);
  const pct = max ? Math.min(100, (count / max) * 100) : 0;
  const done = max !== undefined && max > 0 && count >= max;
  // countdown mode: big number counts down (剩 N), fill still rises with used.
  // 黑色坑洞: the big number is the game's R, the small line the week's resolved.
  const shown = blackHole ? blackHole.remaining : countdown && max ? Math.max(0, max - count) : count;
  // done look lands only at rest; while grabbing, always numbers on unflipped tile
  const showCheck = done && !grabbed;
  const label = blackHole
    ? `遊戲內剩 ${blackHole.remaining} 次；本週 ${count} / ${max}，點一下加一，長按拖曳快速調整`
    : max === undefined
      ? `${count} 次，點一下加一，長按拖曳快速調整`
      : countdown
        ? `剩餘 ${shown} 次，共 ${max} 次，點一下加一，長按拖曳快速調整`
        : `${count} / ${max}，點一下加一，長按拖曳快速調整`;
  return (
    <span ref={wrapRef} className="relative inline-block">
      <button
        className={cn(
          "relative block h-11 w-11 rounded-xl border overflow-hidden select-none transition-colors",
          showCheck ? "bg-emerald-600 border-emerald-600 text-white" : "bg-card hover:border-primary",
          grabbed && "ring-2 ring-primary scale-105 cursor-ns-resize border-primary"
        )}
        style={{ touchAction: "none" }}
        aria-label={label}
        {...handlers}
      >
        <span className="absolute bottom-0 left-0 right-0 bg-emerald-500/25 transition-all" style={{ height: `${pct}%` }} />
        <span className="absolute inset-0 grid place-items-center">
          {showCheck ? (
            <span className="text-lg leading-none text-white">✓</span>
          ) : blackHole ? (
            <span className="font-mono leading-none">
              <span className="block text-base font-semibold">{shown}</span>
              <span className="mt-0.5 block text-[10px] text-muted-foreground">
                {count}/{max}
              </span>
            </span>
          ) : (
            <span className="font-mono leading-none">
              {countdown && <span className="text-[10px] text-muted-foreground">剩</span>}
              <span className="text-base font-semibold">{shown}</span>
              {max !== undefined && <span className="text-[10px] text-muted-foreground">/{max}</span>}
            </span>
          )}
        </span>
      </button>
      {grabbed && (
        <span className="absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground" aria-hidden>
          ↕ 拖曳調整中
        </span>
      )}
      {coach && !grabbed && (
        <span className="absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded border bg-popover px-1.5 py-0.5 text-[10px] text-popover-foreground shadow-md" aria-hidden>
          ↕ 長按拖曳快速加減
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Desktop variant. Desktop and mobile evolve together — every change considers
// both.
// ---------------------------------------------------------------------------

function TaskRowDesktop({ task, value, isAccount, onEdit, portrait, merchantless, onViewInShop }: Props) {
  const toggleCheck = useAppStore((s) => s.toggleCheck);
  const removeCustom = useAppStore((s) => s.removeCustomTask);
  const isHidden = useAppStore((s) => s.isTaskHidden(task.id));
  const onHide = hideWithUndo(task, isHidden);
  const gate = useTapGate();
  const reminderEligible = isEligibleReminderId(task.id);
  const scheduleEligible = task.id === PURPLE_HOLE_ID;
  const purpleReminderEligible = scheduleEligible;
  const hideScope = task.section === "account" ? "（所有角色共用）" : task.serverShared === true ? "（伺服器共用）" : "";
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const style: React.CSSProperties = { transform: CSS.Transform.toString(transform), transition };

  const isCheck = task.type === "check";
  const checked = isCheck ? Boolean(value) : false;
  const count = !isCheck ? (typeof value === "number" ? value : value === true ? 1 : 0) : 0;
  // 黑色坑洞's progress is derived (bank + elapsed dailies + today), not the
  // stored bank; every other row keeps its raw value/max rule.
  const { state: blackHole, writes: blackHoleWrites, writeBlackHole } = useBlackHole(task.id, value, isAccount);
  // A counter with no max is unbounded: done at >= 1 (its tile never shows a ✓).
  const isDone = isCheck ? checked : blackHole ? blackHole.done : count >= (task.max ?? 1);

  const isBarter = task.source === "barter";
  const isShop = task.source === "shop";
  const scroll = isShop ? scrollTarget(task.shopMeta?.rawName ?? task.name) : null;
  const isTrade = isBarter || isShop;
  // No "portrait is broken" flag on this row, unlike the mobile one: the
  // desktop portraits fall back through `ArtImg`, whose failure is terminal
  // (one swap, no retry) and needs no second render.
  const showNpc = isTrade && !!task.npc;
  const getRes = isBarter ? (task.barterMeta?.get ?? "").replace(/ ×\d+$/, "") : "";
  const tradeTitle = displayName(isBarter ? getRes : task.name);
  return (
    <div
      ref={setNodeRef}
      style={style}
      data-task-row="true"
      data-task-id={task.id}
      className={cn(
        // compact: progress lives inside the action tile, so no reserved bar height.
        // No background transition + solid hover + solid floating eye button:
        // Chrome forced-dark repaints translucent/blurred/animating layers per
        // frame and flashes on hover otherwise.
        // Control order on desktop: grip, eye/menu, icon, content, tile
        // (mobile rail stacks eye over grip instead).
        ROW_SHELL_DESKTOP,
        isDone ? "bg-muted/50 border-muted" : "bg-card hover:bg-accent",
        isHidden ? "opacity-50" : "",
        // See the mobile note: the displaced drag source must not hit-test, or
        // it wins its own collisions and the target flickers back to it.
        isDragging ? "pointer-events-none" : ""
      )}
     >
      {/* Leading cluster: grip + eye/menu + icon ride tight (gap-1); the
          tile owns the right end alone now. Eye stays faint until hover.
          Custom rows: the ⋯ menu takes the eye slot (hide lives inside it). */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button {...attributes} {...listeners} className="cursor-grab p-1 opacity-40 hover:opacity-100 touch-none" aria-label="drag">
          <GripVertical className="h-4 w-4" />
        </button>
        {task.source === "custom" ? (
          <RowMenu
            isHidden={isHidden}
            hideScope={hideScope}
            onEdit={onEdit}
            onToggleHidden={onHide}
            onRemove={() => {
              void confirmRemoveTask(task.name).then((ok) => {
                if (ok) removeCustom(task.id);
              });
            }}
          />
        ) : (
          <div className="flex h-7 w-7 items-center justify-center rounded-md border bg-card shadow-sm opacity-20 group-hover:opacity-100 group-focus-within:opacity-100">
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 rounded-md" onClick={onHide} aria-label={`${isHidden ? "show" : "hide"}${hideScope}`}>
              {isHidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            </Button>
          </div>
        )}
        {portrait ? (
          portrait
        ) : showNpc ? (
          task.npc && onViewInShop ? (
            <button
              type="button"
              onClick={() => onViewInShop(task.npc!, task.town, [task.id])}
              aria-label={`在商店查看${tradeTitle}`}
              title={`在商店查看${tradeTitle}`}
              className={cn(PFP_BUTTON, "rounded-full")}
            >
              <ArtImg
                src={npcIconPath(task.npc!)}
                fallbackSrc={NPC_PLACEHOLDER_SRC}
                alt=""
                aria-hidden
                className={PFP_DESKTOP}
                loading="lazy"
              />
            </button>
          ) : (
            <ArtImg
              src={npcIconPath(task.npc!)}
              fallbackSrc={NPC_PLACEHOLDER_SRC}
              alt={task.npc!}
              className={PFP_DESKTOP}
              loading="lazy"
            />
          )
        ) : (
          <span className="h-[50px] w-[50px] shrink-0 grid place-items-center text-2xl leading-none select-none" aria-hidden>
            {task.icon}
          </span>
        )}
      </div>
      {isTrade ? (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn("text-sm font-bold text-primary truncate")}>{tradeTitle}</span>
            {reminderEligible && <ReminderBell lane="hourly" taskId={task.id} taskName={task.name} />}
            {isBarter && task.priority === "must" && <span className="rounded bg-red-100 text-red-700 dark:bg-red-900/30 px-1.5 py-0.5 text-[10px] shrink-0">必換</span>}
            {task.serverShared === true && <span className="rounded bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300 px-1.5 py-0.5 text-[10px] shrink-0">伺服器</span>}
            {task.endTime && <EventTag endTime={task.endTime} />}
            {!merchantless && (
              <span className="ml-auto flex items-center gap-1 shrink-0 min-w-0">
                <span className={cn(META_NPC, "truncate")}>{task.npc}</span>
                <span className={cn(META_TOWN, "truncate")}>· {task.town}</span>
              </span>
            )}
          </div>
          {isBarter ? (
            <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground min-w-0">
              <span className={cn("truncate", META_COST)}>
                <MaterialHoverCard
                  give={task.barterMeta?.give ?? ""}
                  get={task.barterMeta?.get ?? ""}
                  compact
                  times={barterTimes(task)}
                />
              </span>
              {task.barterMeta?.limit ? <span className={cn(META_LIMIT, "ml-auto")}>{limitDisplay(task.barterMeta.limit)}</span> : null}
            </div>
          ) : scroll ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-xs min-w-0">
              <span className="min-w-0 truncate text-muted-foreground">
                {scroll.kind === "area" ? "區域：" : "委託："}
                {scroll.kind === "area" ? scroll.target : (
                  <MaterialHoverCard give={scroll.target} get="" terse getless />
                )}
              </span>
              {task.shopMeta && (
                <span className="shrink-0 opacity-60">
                  <ShopPrice meta={task.shopMeta} />
                </span>
              )}
              {task.shopMeta?.limit ? <span className={cn(META_LIMIT, "ml-auto")}>{limitDisplay(task.shopMeta.limit)}</span> : null}
            </div>
          ) : (
            <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground min-w-0">
              <span className={cn("truncate", META_COST)}>
                <ShopPrice meta={task.shopMeta} cap={task.max} />
              </span>
              {task.shopMeta?.limit ? <span className={cn(META_LIMIT, "ml-auto")}>{limitDisplay(task.shopMeta.limit)}</span> : null}
            </div>
          )}
          {task.notes && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1 italic line-clamp-1">📝 {task.notes}</p>}
        </div>
      ) : (
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn("text-sm font-medium truncate")}>{task.name}</span>
          {reminderEligible && <ReminderBell lane="hourly" taskId={task.id} taskName={task.name} />}
          {purpleReminderEligible && <ReminderBell lane="purple" taskId={task.id} taskName={task.name} />}
          {task.priority === "must" && <span className="rounded bg-red-100 text-red-700 dark:bg-red-900/30 px-1.5 py-0.5 text-[10px]">必做</span>}
          {task.source === "custom" && <span className="rounded bg-blue-100 text-blue-700 dark:bg-blue-900/30 px-1.5 py-0.5 text-[10px]">自訂</span>}
          {task.weekendOnly && <WeekendTag />}
          {task.endTime && <EventTag endTime={task.endTime} />}
          {/* The schedule marks ride the TITLE line, at desktop only. They used to
              have a band of their own, which made 深淵的黑色坑洞 the one 107px row in
              an otherwise uniform 88px list — and a height outlier destabilises the
              sort strategy's boundary maths, so drags near it flickered. The title
              line already wraps and carries the same class of small status marks
              (必做, 自訂), so they belong here.

              Desktop ONLY: mobile's title line is `nowrap` with ~55px spare, and the
              badge needs ~90px, so folding it in there would truncate the task name.
              Mobile keeps its own band. */}
          {scheduleEligible && (
            <>
              <ScheduleBadges />
              <SchedulePopover taskName={task.name} />
            </>
          )}
        </div>
        <p className="text-xs text-muted-foreground leading-snug break-words whitespace-pre-wrap mt-0.5 line-clamp-2 min-h-[32px] md:min-h-[32px] md:line-clamp-2">
          {task.desc || "\u00A0"}
        </p>
        {task.notes && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1 italic line-clamp-1">📝 {task.notes}</p>}
      </div>
      )}

      {/* action slot hugs the 56px tile — identical box for check and counter. */}
      <div className={TICKER_BOX_DESKTOP}>
        {isCheck ? (
          <button
            className={cn(
              "h-14 w-14 rounded-xl border grid place-items-center transition-colors",
              checked ? "bg-emerald-600 border-emerald-600 text-white" : "bg-card hover:border-primary"
            )}
            {...gate.handlers}
            onClick={(e) => {
              if (!gate.ownsClick(e)) return;
              celebrateAfterWrite(task.section, controlPoint(e), () =>
                task.id === BLACK_HOLE_DAILY_ID
                  ? writeBlackHole({ today: !checked }, isAccount)
                  : toggleCheck(task.id, isAccount)
              );
            }}
            aria-label={task.name}
            role="checkbox"
            aria-checked={checked}
          >
            <span className="text-xl leading-none">{checked ? "✓" : ""}</span>
          </button>
        ) : blackHole && blackHoleWrites ? (
          <CounterTileDesktop
            taskId={task.id}
            count={blackHole.resolved}
            max={BLACK_HOLE_WEEK_MAX}
            isAccount={isAccount}
            section={task.section}
            blackHole={{ remaining: blackHole.remaining, writes: blackHoleWrites }}
          />
        ) : (
          <CounterTileDesktop taskId={task.id} count={count} max={task.max} isAccount={isAccount} countdown={task.type === "countdown"} section={task.section} />
        )}
      </div>
    </div>
  );
}

// Tap tile for counters: tap = +1, full tile taps back to 0 (like unchecking),
// right-click = −1. Hold 0.3s → grab, drag vertically to adjust fast.
// Progress is the fill rising inside the tile.
function CounterTileDesktop({ taskId, count, max, isAccount, countdown, section, blackHole }: {
  taskId: string;
  count: number;
  /** absent = unbounded: bare count, no ✓ */
  max?: number;
  isAccount: boolean;
  countdown?: boolean;
  section: TaskSection;
  /** 黑色坑洞: `count` is the derived week progress (0..14) and the big number
   *  is the game's combined attempts left (0..8). */
  blackHole?: { remaining: number; writes: CounterWrites };
}) {
  const { grabbed, coach, wrapRef, handlers } = useGrabCounter(taskId, count, max ?? 0, isAccount, section, blackHole?.writes);
  const pct = max ? Math.min(100, (count / max) * 100) : 0;
  const done = max !== undefined && max > 0 && count >= max;
  // countdown mode: big number counts down (剩 N), fill still rises with used.
  // 黑色坑洞: the big number is the game's R, the small line the week's resolved.
  const shown = blackHole ? blackHole.remaining : countdown && max ? Math.max(0, max - count) : count;
  // done look lands only at rest; while grabbing, always numbers on unflipped tile
  const showCheck = done && !grabbed;
  const label = blackHole
    ? `遊戲內剩 ${blackHole.remaining} 次；本週 ${count} / ${max}，點一下加一，長按拖曳快速調整`
    : max === undefined
      ? `${count} 次，點一下加一，長按拖曳快速調整`
      : countdown
        ? `剩餘 ${shown} 次，共 ${max} 次，點一下加一，長按拖曳快速調整`
        : `${count} / ${max}，點一下加一，長按拖曳快速調整`;
  return (
    <span ref={wrapRef} className="relative inline-block">
      <button
        className={cn(
          "relative block h-14 w-14 rounded-xl border overflow-hidden select-none transition-colors",
          showCheck ? "bg-emerald-600 border-emerald-600 text-white" : "bg-card hover:border-primary",
          grabbed && "ring-2 ring-primary scale-105 cursor-ns-resize border-primary"
        )}
        style={{ touchAction: "none" }}
        aria-label={label}
        {...handlers}
      >
        <span className="absolute bottom-0 left-0 right-0 bg-emerald-500/25 transition-all" style={{ height: `${pct}%` }} />
        <span className="absolute inset-0 grid place-items-center">
          {showCheck ? (
            <span className="text-xl leading-none text-white">✓</span>
          ) : blackHole ? (
            <span className="font-mono leading-none">
              <span className="block text-lg font-semibold">
                <span className="mr-0.5 text-[10px] text-muted-foreground">剩</span>
                {shown}
              </span>
              <span className="mt-0.5 block text-[10px] text-muted-foreground">
                本週 {count}/{max}
              </span>
            </span>
          ) : (
            <span className="font-mono leading-none">
              {countdown && <span className="text-[10px] text-muted-foreground">剩</span>}
              <span className="text-lg font-semibold">{shown}</span>
              {max !== undefined && <span className="text-[10px] text-muted-foreground">/{max}</span>}
            </span>
          )}
        </span>
      </button>
      {grabbed && (
        <span className="absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground" aria-hidden>
          ↕ 拖曳調整中
        </span>
      )}
      {coach && !grabbed && (
        <span className="absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded border bg-popover px-1.5 py-0.5 text-[10px] text-popover-foreground shadow-md" aria-hidden>
          ↕ 長按拖曳快速加減
        </span>
      )}
    </span>
  );
}
