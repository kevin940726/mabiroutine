import { Activity, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/store/useAppStore";
import { barterTaskForPin } from "@/lib/shops";
import trackerJson from "@/data/tracker.json";
import { summarizeProgress } from "@/lib/progress";
import { topLevelTasks } from "@/lib/subTasks";
import { writeShopJumpParams } from "@/lib/shopJump";
import { CharacterTabs, SortableCharMenu } from "@/components/CharacterTabs";
import { TrackerSection } from "@/components/TrackerSection";
import { HeaderCountdown } from "@/components/HeaderCountdown";
import { SyncToasts } from "@/sync/SyncToasts";
import { SyncDialog } from "@/sync/SyncDialog";
import { useSyncEngine } from "@/sync/useSyncEngine";
import { syncAndResets, markActivity, toast } from "@/sync/session";
import { ExpSettingsDialog } from "@/components/ExpSettingsDialog";
import { ConfirmHost, confirmRemoveCharacter, confirmResetAll } from "@/components/ConfirmDialog";
import { PillProgress } from "@/components/PillProgress";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SyncImport } from "@/sync/SyncImport";
import { LinkFeed } from "@/link/LinkFeed";
import { useLinkEnabled } from "@/lib/link/flag";
import { useLinkStatus } from "@/link/status";
import { maybeSendSessionTelemetry } from "@/lib/telemetry";
import { useSyncStatus } from "@/sync/status";
import { AppMenu } from "@/components/AppMenu";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useNow } from "@/hooks/useNow";
import { useTheme } from "@/hooks/useTheme";
import { useHourlyReminders, useReminderDeepLink } from "@/hooks/useHourlyReminders";
import { usePurpleHoleReminders } from "@/hooks/usePurpleHoleReminders";
import { PURPLE_HOLE_ID, isScheduledToday } from "@/lib/purpleHole";
import { isEventLive } from "@/lib/events";
import { isWeekendRowLive } from "@/lib/reset";
import { BLACK_HOLE_DAILY_ID, blackHoleProgressTask, blackHoleProgressValue } from "@/lib/blackHole";
import { healClaimedReminderLanes } from "@/lib/serverPush";
import { takeUpdateAcknowledgement, takeUpdateReceipt } from "@/lib/updatePrompt";
import { useWhatsNew } from "@/lib/whatsNew";
import { focusSelectOnMount } from "@/lib/utils";
import type { Task, TaskSection } from "@/lib/types";
import { Plus, Pencil, Check, X, Trash2, ChevronDown, MoreHorizontal } from "lucide-react";
import { Analytics } from "@vercel/analytics/react";

const BUILTIN_TASKS = trackerJson as Task[];

const MerchantPanel = lazy(() =>
  import("@/components/MerchantPanel").then((m) => ({ default: m.MerchantPanel }))
);
const AddTaskDialog = lazy(() =>
  import("@/components/AddTaskDialog").then((m) => ({ default: m.AddTaskDialog }))
);

/** The app shell's content width, shared by the header, the tab row and `<main>`.
 *
 *  PX rather than a `max-w-*` token: a rem cap resolves against the browser's default
 *  font size, which moves the content width for a reader at 20px even though that
 *  setting should only size text. One constant rather than the class repeated three
 *  times, because a shell whose rows disagree about their cap stops lining up. */
const SHELL = "mx-auto max-w-[896px]";

export default function App() {
  const chars = useAppStore((s) => s.characters);
  const active = useAppStore((s) => s.getActiveChar());
  const accountValues = useAppStore((s) => s.accountValues);
  const hiddenAccountTaskIds = useAppStore((s) => s.hiddenAccountTaskIds);
  const prefs = useAppStore((s) => s.prefs);
  const hasHydrated = useAppStore((s) => s._hasHydrated);
  const exportJson = useAppStore((s) => s.exportJson);
  const importJson = useAppStore((s) => s.importJson);
  const resetAll = useAppStore((s) => s.resetAll);
  const customTasks = useAppStore((s) => s.customTasks);
  const barterPins = useAppStore((s) => s.barterPins);
  const { acknowledgeDot } = useWhatsNew();
  // Slow ticker for the derived progress values (黑色坑洞's elapsed dailies):
  // the overall ring must roll at 06:00 even while the app sits open.
  const nowMs = useNow(30_000);
  const [tab, setTab] = useState<"tracker" | "barter">("tracker");
  const linkOn = useLinkEnabled();
  // The shop panel's tracker-jump entry, published through its `jumpRef` prop
  // (assigned during the panel's render, so it survives Activity's hidden-tab
  // effect teardown — see the prop's comment). A ref (not state) because it is
  // write-once machinery, not render input — and because the writer
  // (MerchantPanel's render) and the reader (a tracker portrait click) live in
  // different tabs that never render together.
  const shopJumpRef = useRef<((npc: string, town: string | undefined, pinIds: string[]) => void) | null>(null);
  /** Tracker portrait click → that row's NPC shop, flashed. The tab switch is
   *  App's (it owns `tab`); the filter reset + flash is the panel's, fired
   *  through the ref while the shop is still hidden — its flash/scroll effect
   *  runs once Activity shows it. Batched in one handler, so no intermediate
   *  paint.
   *
   *  If the ref is empty the shop chunk has not loaded yet (the first second of
   *  app life): leave the same deep link in the URL instead, which the panel's
   *  one-shot landing honors on mount. Either path lands identically. */
  const goToShopItem = useCallback((npc: string, town: string | undefined, pinIds: string[]) => {
    setTab("barter");
    if (shopJumpRef.current) shopJumpRef.current(npc, town, pinIds);
    else writeShopJumpParams(npc, town, pinIds);
  }, []);
  const [addOpen, setAddOpen] = useState(false);
  const [addMounted, setAddMounted] = useState(false); // mount (and fetch) the dialog chunk on first open only
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  // Which section a NEW custom task starts in. Set by the per-section 新增
  // buttons; ignored when editing (the task's own saved pair wins). Reset to
  // null when the dialog closes so a later add from elsewhere does not inherit it.
  const [addSection, setAddSection] = useState<TaskSection | null>(null);
  const [compact, setCompact] = useState(false);
  const [pillRenaming, setPillRenaming] = useState(false);
  const [pillDraft, setPillDraft] = useState("");
  // desktop pill still uses its own rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const isMobile = useIsMobile();
  const theme = useTheme();
  const sync = useSyncEngine(hasHydrated);
  const linkStatus = useLinkStatus();
  const syncStatus = useSyncStatus();
  const telemetryRef = useRef({
    linkOn: false,
    linkConn: false,
    sync: false,
    chars: 0,
    theme: "system",
  });
  telemetryRef.current = {
    linkOn,
    linkConn: linkStatus.phase === "connected" || linkStatus.phase === "polling",
    sync: Boolean(syncStatus.linked),
    chars: chars.length,
    theme: theme.mode,
  };

  useEffect(() => {
    if (!hasHydrated) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        maybeSendSessionTelemetry(telemetryRef.current);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [hasHydrated]);

  // Boot splash (index.html inline): covered the white gap while the JS
  // bundle downloaded/parsed. Fade out on first commit — the fade masks any
  // hex seam with the app background — then remove the node so it can never
  // intercept input. Runs once per mount, not gated on hydration: the shell
  // is already worth showing while sync settles.
  useEffect(() => {
    const el = document.getElementById("boot-splash");
    if (!el) return;
    let t2 = 0;
    const raf = requestAnimationFrame(() => {
      el.classList.add("boot-hide");
      t2 = window.setTimeout(() => el.remove(), 260);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (t2) window.clearTimeout(t2);
    };
  }, []);

  useEffect(() => {
    if (!hasHydrated) return;
    const acknowledged = takeUpdateAcknowledgement();
    if (!takeUpdateReceipt()) return;
    toast("已更新到最新版");
    if (acknowledged) acknowledgeDot();
  }, [hasHydrated, acknowledgeDot]);

  // Boot + focus entry points — always pull-first (syncAndResets): the reset's
  // tombstone decision needs fresh peer markers, or a late-waking device
  // nukes the peer's same-bucket progress. Boot included (the store no
  // longer self-checks on hydrate, for the same reason).
  // The periodic cadence lives in useSyncEngine, as one timer:
  // this effect owns ordering on wake only, never the timer — two timers
  // would double every poll's commands.
  useEffect(() => {
    if (!hasHydrated) return;
    void syncAndResets();
    // also on focus (visible wakes adopt-then-prune; hidden tabs stay quiet —
    // useSyncEngine owns the hidden-tab push flush)
    const onFocus = () => {
      markActivity();
      void syncAndResets();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [hasHydrated]);

  // Local event reminders (MVP): page timer fires at :00 Taipei while the
  // app is open, one collapsed card for subscribed-but-undone tasks. Runs
  // only when at least one task is subscribed — zero timers otherwise.
  const hasReminders = useAppStore((s) => (s.hourlyReminders ?? []).length > 0);
  useHourlyReminders(hasHydrated && hasReminders);
  // Purple-hole lane (15-min-early fire): separate list.
  const hasPurpleReminders = useAppStore((s) => (s.purpleHoleReminders ?? []).length > 0);
  usePurpleHoleReminders(hasHydrated && hasPurpleReminders);
  // One-shot repair, after hydration: a pre-2026-10-07 sync could clear a
  // reminder lane while its endpoint claim survived (bell on, page timer
  // dead). App-level, so a hidden or filtered-out row still heals. See
  // healClaimedReminderLanes.
  useEffect(() => {
    if (!hasHydrated) return;
    healClaimedReminderLanes();
  }, [hasHydrated]);
  // Reminder-tap landing (?task=&chars=): resolve the character, scroll to
  // the row, flash it once. Runs for every load — cheap no-op without params.
  useReminderDeepLink(hasHydrated);

  // compact pill toggles at a simple scroll threshold
  useEffect(() => {
    const onScroll = () => setCompact(window.scrollY > 200);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const handleExport = () => {
    const blob = new Blob([exportJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mabiroutine-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const handleImport = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const txt = await f.text();
      importJson(txt);
    };
    input.click();
  };
  const handleResetAll = () => {
    void confirmResetAll().then((ok) => {
      if (ok) resetAll();
    });
  };

  // purple-hole row renders on spawn days (off-day parking happens
  // render-side in TrackerSection). The header overall also excludes it when
  // today is not a spawn day.
  const purpleToday = isScheduledToday();
  const excludePurple = (t: Task) => t.id === PURPLE_HOLE_ID && !purpleToday;
  // An event row is live only before its hardcoded endTime; the 30s clock in
  // `useNow` is what removes it without a reload.
  const eventLive = (t: Task) => isEventLive(t.endTime, nowMs);
  // Runs before the lists, so a closed row leaves the totals and denominators
  // with it and never reaches TrackerSection's hidden parking.
  const weekendLive = (t: Task) => isWeekendRowLive(t, new Date(nowMs));

  // overall progress for active char + account (hidden tasks excluded):
  // builtins + custom + pinned barter, same ruler as the section badges.
  const overall = (() => {
    if (!active) return { pct: 0, done: 0, total: 0 };
    const hidden = new Set([...active.hiddenTaskIds, ...hiddenAccountTaskIds]);
    const pinnedBarter = barterPins
      .map((id) => barterTaskForPin(id))
      .filter((t): t is Task => !!t && !hidden.has(t.id));
    const all = topLevelTasks([...BUILTIN_TASKS, ...customTasks, ...pinnedBarter])
      .filter((t) => !hidden.has(t.id) && !excludePurple(t) && eventLive(t) && weekendLive(t))
      // 黑色坑洞's ruler is resolved over the week's 14, not the stored bank
      // (the bank alone would read as done at 7, mid-week).
      .map(blackHoleProgressTask);
    const { done, total, percent } = summarizeProgress(all, (t) => {
      const raw = t.section === "account" || t.serverShared === true ? accountValues[t.id] : active.taskValues[t.id];
      return blackHoleProgressValue(t, raw, active.taskValues[BLACK_HOLE_DAILY_ID], new Date(nowMs));
    });
    return { pct: percent, done, total };
  })();

  // Daily list keeps the row — TrackerSection parks
  // it into 已隱藏項目 on off-days (render-only, stays out of progress).
  // Sub-tasks are dropped: a quest's sub-counters render inside the parent row,
  // never as a top-level row or a section denominator.
  const topBuiltins = topLevelTasks(BUILTIN_TASKS).filter(eventLive).filter(weekendLive);
  const dailyTasks = topBuiltins.filter(
    (t) => t.section === "daily"
  );
  const weeklyTasks = topBuiltins.filter((t) => t.section === "weekly");
  const accountTasks = topBuiltins.filter((t) => t.section === "account");
  const dailyWithCustom = [...dailyTasks, ...customTasks.filter((t) => t.section === "daily")];
  const weeklyWithCustom = [...weeklyTasks, ...customTasks.filter((t) => t.section === "weekly")];
  const accountWithCustom = [...accountTasks, ...customTasks.filter((t) => t.section === "account")];

  const openDialog = (editing: Task | null, section: TaskSection | null = null) => {
    setEditingTask(editing);
    setAddSection(editing ? null : section);
    setAddMounted(true);
    setAddOpen(true);
  };
  const openEdit = (t: Task) => openDialog(t);
  const openAdd = (section: TaskSection) => openDialog(null, section);

  if (!hasHydrated) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-muted-foreground">載入中...</div>;
  }

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        跳到主內容
      </a>
      {/* Header. Width comes from `SHELL`; the px rationale is on the constant.
          It is also the width the shop's grid is tuned against: 896 - px-4 leaves the
          grid 864px, which clears its 4-column threshold, so the shop shows 4 columns. */}
        <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className={`${SHELL} px-3 sm:px-4 py-[10px] sm:py-3 flex items-center justify-between gap-2 sm:gap-3`}>
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <img src="/logo-96.png" alt="MabiRoutine" className="h-7 w-7 sm:h-8 sm:w-8 object-contain shrink-0" />
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-semibold leading-none truncate">
                MabiRoutine
              </h1>
              {isMobile ? null : (
                <p className="text-xs text-muted-foreground">瑪奇 Mobile 日課追蹤 · 06:00 重置</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <HeaderCountdown />
            <AppMenu
              mode={theme.mode}
              setMode={theme.setMode}
              onSync={() => sync.setOpen(true)}
              onExport={handleExport}
              onImport={handleImport}
              onReset={handleResetAll}
              now={nowMs}
            />
          </div>
        </div>
      </header>

      {/* The character pill is tracker-only. In the barter tab it carried state
          that tab never reads (a character name and progress ring over a grid
          whose pins are global), so that tab gets its own filter pill instead —
          rendered inside MerchantPanel, which owns the filter state. */}
      {tab === "tracker" && (isMobile ? (
      <>
      {/* compact pill — single line: progress + ‹ char › stepper + add + ⋯ menu */}
      <div
        className={`fixed left-1/2 -translate-x-1/2 z-30 transition-all duration-300 ${compact ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2 pointer-events-none"}`}
        style={{ top: 70 }}
      >
        <div className="flex items-center gap-2 rounded-full border bg-card shadow-md px-3.5 py-1.5 whitespace-nowrap max-w-[calc(100svw-2rem)] text-xs relative isolate overflow-hidden">
          <PillProgress pct={overall.pct} />
          <div className="h-4 w-px bg-border shrink-0" />
          {pillRenaming ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (active && pillDraft.trim()) useAppStore.getState().renameCharacter(active.id, pillDraft.trim());
                setPillRenaming(false);
              }}
              className="flex items-center gap-1"
            >
              <input
                ref={focusSelectOnMount}
                value={pillDraft}
                onChange={(e) => setPillDraft(e.target.value)}
                className="h-7 w-24 rounded-full text-base px-2.5 bg-background border border-input"
                placeholder="名稱"
              />
              <button type="submit" className="h-7 w-7 shrink-0 grid place-items-center rounded-full bg-primary text-primary-foreground" aria-label="save rename">
                <Check className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => setPillRenaming(false)} className="h-7 w-7 shrink-0 grid place-items-center rounded-full hover:bg-accent" aria-label="cancel rename">
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          ) : (
            <>
              <span className="flex items-center shrink-0">
                {/* roster jump: name opens the non-modal radio list */}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <button
                      className="flex min-w-[12ch] max-w-[12ch] shrink-0 items-center justify-between gap-1 truncate rounded-full px-1 py-1 text-xs font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label="switch character"
                    >
                      <span className="truncate">{active?.name}</span>
                      <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center" className="min-w-[8rem]">
                    <SortableCharMenu
                      activeId={active?.id ?? ""}
                      onSelect={(v) => useAppStore.getState().setActiveChar(v)}
                    />
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
              <button
                type="button"
                className="h-7 w-7 shrink-0 grid place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30 disabled:pointer-events-none"
                onClick={() => useAppStore.getState().addCharacter()}
                disabled={chars.length >= 6}
                aria-label="add character"
              >
                <Plus className="h-4 w-4" />
              </button>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    className="h-7 w-7 shrink-0 grid place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="character actions"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-32">
                  <DropdownMenuItem
                    onSelect={() => {
                      if (active) setPillDraft(active.name);
                      setPillRenaming(true);
                    }}
                    className="text-xs"
                  >
                    <Pencil className="h-3.5 w-3.5" />重新命名
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={chars.length <= 1}
                    onSelect={() => {
                      if (!active || chars.length <= 1) return;
                      void confirmRemoveCharacter(active.name).then((ok) => {
                        if (ok) useAppStore.getState().removeCharacter(active.id);
                      });
                    }}
                    className="text-xs text-destructive focus:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />刪除角色
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>
      </>
      ) : (
      <>
      {/* desktop pill */}
      <div
        className={`fixed left-1/2 -translate-x-1/2 z-30 transition-all duration-300 ${compact ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2 pointer-events-none"}`}
        style={{ top: 88 }}
      >
        <div className="flex items-center gap-2 rounded-full border bg-card shadow-md px-3.5 py-1.5 w-max max-w-[calc(100svw-2rem)] flex-wrap justify-center text-xs relative isolate overflow-hidden">
          <PillProgress pct={overall.pct} />
          <div className="h-4 w-px bg-border shrink-0" />
          {renamingId === active?.id ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (active) useAppStore.getState().renameCharacter(active.id, renameDraft);
                setRenamingId(null);
              }}
              className="flex items-center gap-1"
            >
              <Input ref={focusSelectOnMount} value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)} className="h-7 w-24 rounded-full text-base px-2.5" placeholder="名稱" />
              <button type="submit" className="h-7 w-7 shrink-0 grid place-items-center rounded-full bg-primary text-primary-foreground" aria-label="save rename">
                <Check className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => setRenamingId(null)} className="h-7 w-7 shrink-0 grid place-items-center rounded-full border hover:bg-accent" aria-label="cancel rename">
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          ) : (
            <>
              {/* character switcher: DropdownMenu (non-modal) instead of Select —
                  Radix Select always scroll-locks (scrollbar vanishes + body
                  padding shifts the fixed pill); this never touches the page. */}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button className="flex h-7 w-auto min-w-[120px] items-center justify-between gap-1 rounded-full border border-input bg-transparent px-2.5 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="truncate">{active?.name ?? "選擇角色"}</span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="center">
                  <SortableCharMenu
                    activeId={active?.id ?? ""}
                    onSelect={(v) => useAppStore.getState().setActiveChar(v)}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 rounded-full"
                onClick={() => {
                  if (!active) return;
                  setRenamingId(active.id);
                  setRenameDraft(active.name);
                }}
                aria-label="rename character"
              >
                <Pencil className="h-3 w-3" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 rounded-full hover:text-destructive disabled:opacity-30 disabled:pointer-events-none"
                onClick={() => {
                  if (!active || chars.length <= 1) return;
                  void confirmRemoveCharacter(active.name).then((ok) => {
                    if (ok) useAppStore.getState().removeCharacter(active.id);
                  });
                }}
                disabled={chars.length <= 1}
                aria-label="remove character"
              >
                <Trash2 className="h-3 w-3" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 rounded-full"
                onClick={() => useAppStore.getState().addCharacter()}
                disabled={chars.length >= 6}
                aria-label="add character"
              >
                <Plus className="h-3 w-3" />
              </Button>
            </>
          )}
          <div className="h-4 w-px bg-border shrink-0" />
          <label className="flex items-center gap-1.5 text-xs shrink-0">
            <span>隱藏已完成</span>
            <Switch
              checked={prefs.hideCompleted}
              onCheckedChange={(v) => useAppStore.setState((s) => ({ prefs: { ...s.prefs, hideCompleted: v } }))}
            />
          </label>
        </div>
      </div>
      </>
      ))}

      <main id="main" tabIndex={-1} className={`${SHELL} px-4 py-6 space-y-6 focus:outline-none`}>

        {/* tabs */}
        <div className="flex items-center gap-2 border-b max-sm:gap-1.5" role="tablist" aria-label="主分頁">
          <button role="tab" aria-selected={tab === "tracker"} onClick={() => setTab("tracker")} className={`whitespace-nowrap px-3 py-2 text-sm font-medium border-b-2 -mb-px sm:px-4 ${tab === "tracker" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            任務追蹤
          </button>
          <button role="tab" aria-selected={tab === "barter"} onClick={() => setTab("barter")} className={`whitespace-nowrap px-3 py-2 text-sm font-medium border-b-2 -mb-px sm:px-4 ${tab === "barter" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            商店 / 以物易物
          </button>
        </div>

        {/* Both tabs stay MOUNTED; only one is visible. Switching used to unmount the
            inactive one, so returning to 以物易物 remounted MerchantPanel and lost
            everything it owns: the 優先度/類型 filters reset to their defaults, and the
            selected merchant only reappeared because ?npc= was still in the URL. The
            remount also repainted a reset view for a frame, which read as a flash.

            <Activity> is the fix rather than a CSS `hidden`, because it also tears down
            the hidden subtree's effects (timers, listeners) while keeping its state and
            DOM. A hidden-but-running shop panel would keep its focus timer alive for a
            tab nobody is looking at. React 19.2; exported as a stable name.

            Window scroll is NOT preserved, and does not need to be: the tab bar is in
            flow well down the page, so reaching it means scrolling back up (measured:
            172px from the top at load, -1828px when scrolled 2000px), and there is
            nothing meaningful to restore. */}
        <Activity mode={tab === "tracker" ? "visible" : "hidden"}>
          {/* Everything tracker-scoped now lives INSIDE this tab rather than in a
              nav bar above <main>, so the shop tab carries none of it: the progress
              summary reads the active character's tasks, 隱藏已完成 filters those same
              rows, CharacterTabs switches the character those rows belong to, and
              新增自訂 adds a custom row to them. None of the four means anything on the
              shop tab, whose pins are a single global list every character shares.
              Keeping them here also makes the two tabs structurally parallel — each
              owns its own controls. */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">{overall.pct}%</span>
              <div className="h-2 w-28 rounded-full bg-muted overflow-hidden">
                <div className="h-full bg-primary transition-all" style={{ width: `${overall.pct}%` }} />
              </div>
              <span className="text-xs text-muted-foreground">
                {active?.name} {overall.done}/{overall.total}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Label htmlFor="hideDone" className="text-xs whitespace-nowrap">
                隱藏已完成
              </Label>
              <Switch
                checked={prefs.hideCompleted}
                onCheckedChange={(v) => useAppStore.setState((s) => ({ prefs: { ...s.prefs, hideCompleted: v } }))}
              />
            </div>
          </div>
          <CharacterTabs />
          <div className="grid gap-6 grid-cols-1">
            <TrackerSection title="每日任務" icon="☀️" tasks={dailyWithCustom} isAccount={false} section="daily" onEditTask={openEdit} onAdd={openAdd} onViewInShop={goToShopItem} />
            <TrackerSection title="每週任務" icon="🗓️" tasks={weeklyWithCustom} isAccount={false} section="weekly" onEditTask={openEdit} onAdd={openAdd} onViewInShop={goToShopItem} />
            <TrackerSection title="帳號共通" icon="👥" tasks={accountWithCustom} isAccount={true} section="account" onEditTask={openEdit} onAdd={openAdd} onViewInShop={goToShopItem} />
          </div>
        </Activity>
        <Activity mode={tab === "barter" ? "visible" : "hidden"}>
          <Suspense
            fallback={
              <div className="grid gap-6 grid-cols-1" role="status" aria-label="載入中">
                {[0, 1].map((i) => (
                  <div key={i} className="h-40 animate-pulse rounded-xl border bg-card" />
                ))}
              </div>
            }
          >
            <MerchantPanel jumpRef={shopJumpRef} onNavigateTab={setTab} />
          </Suspense>
        </Activity>

        <Separator />
        <div className="flex flex-wrap gap-2 items-center justify-between">
          <div className="flex flex-wrap gap-2">
            <ExpSettingsDialog />
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <a
              href="https://github.com/kevin940726/mabiroutine"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline underline-offset-2"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" className="h-3.5 w-3.5" aria-hidden="true">
                <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
              </svg>
              GitHub
            </a>
            <span>角色數 {chars.length}</span>
          </div>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          ℹ️ 重置時間 06:00 已依台服官方公告驗證。資料為本地儲存，亦可選用跨裝置同步。<br />
          釘選：<span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-600 inline-block" /> 已釘選</span> = 點擊切換，所有角色共用（商店 / 以物易物頁）。
        </p>

        <p className="text-xs text-muted-foreground leading-relaxed">
          資料來源：
          <a className="underline underline-offset-2" href="https://mabinogimobile.nipponhashi.com/tracker/" target="_blank" rel="noreferrer">瑪奇Mobile Wiki DB</a>
          （追蹤器；
          <a className="underline underline-offset-2" href="https://mabinogimobile.nipponhashi.com/barter/" target="_blank" rel="noreferrer">以物易物</a>
          僅對照）・
          <a className="underline underline-offset-2" href="https://mabinogi-mobile-notebook.vercel.app/" target="_blank" rel="noreferrer">Meowka 以物易物記事本</a>・
          <a className="underline underline-offset-2" href="https://mabi.yenyen.dev/" target="_blank" rel="noreferrer">yenyen 繁中資料庫</a>・
          <a className="underline underline-offset-2" href="https://mabitw.com/daily" target="_blank" rel="noreferrer">mabitw</a>・
          <a className="underline underline-offset-2" href="https://bobogameguides.com/mabinogi-mobile/checklist/daily/" target="_blank" rel="noreferrer">bobogameguides</a>
          <br />
          本站為非官方粉絲工具，與 NEXON / devCAT 無關；遊戲名稱、NPC、道具等權利歸原權利人所有（NPC 頭像自截自遊戲畫面），數值以遊戲內為準。權利疑慮請開{" "}
          <a className="underline underline-offset-2" href="https://github.com/kevin940726/mabiroutine/issues" target="_blank" rel="noreferrer">GitHub issue</a>，會下架相關內容。
        </p>
      </main>

      {addMounted && (
      <Suspense fallback={null}>
        <AddTaskDialog
          key={`${addOpen}-${editingTask?.id ?? "new"}-${addSection ?? ""}`}
          open={addOpen}
          onOpenChange={(v) => { setAddOpen(v); if (!v) { setEditingTask(null); setAddSection(null); } }}
          editing={editingTask}
          defaultSection={addSection ?? undefined}
        />
      </Suspense>
      )}
      <SyncDialog engine={sync} />
      {linkOn && <LinkFeed />}
      <SyncToasts />
      <SyncImport />
      <ConfirmHost />
      <Analytics />
    </div>
  );
}
