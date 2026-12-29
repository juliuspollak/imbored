import BottomNavigation from "./components/BottomNavigation.jsx";
import Page from "./components/Page.jsx";
import PageHeader from "./components/PageHeader.jsx";
import AccountSafety from "./AccountSafety.jsx";
import SafetyNotice from "./components/SafetyNotice.jsx";
import TermsGate from "./TermsGate.jsx";
import { useState, useEffect, useLayoutEffect, useRef, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { LogOut, Users, User, BarChart3, MessageSquare, Sparkles, Shield, Grid3x3, Gift, MessagesSquare, Flag } from "lucide-react";
import Home from "./Home.jsx";
import GameHomeButton from "./GameHomeButton.jsx";
import Login from "./Login.jsx";
import ProfileSetup from "./ProfileSetup.jsx";
import BlockedAccount from "./BlockedAccount.jsx";
import ModePill from "./ModePill.jsx";
import ChallengeGate from "./ChallengeGate.jsx";
import OnlineWidget from "./OnlineWidget.jsx";
import PokeOverlay from "./PokeOverlay.jsx";
import ErrorBoundary from "./ErrorBoundary.jsx";
import NotificationPermissionPrompt from "./components/NotificationPermissionPrompt.jsx";
import { AuthProvider, useAuth } from "./lib/AuthContext.jsx";

// Games and the less-frequently-visited screens (circles/stats/admin/etc.) are
// code-split so a first-time visitor's initial bundle only has to include
// Home + Login + auth plumbing, not all five puzzle games and every admin
// tool. Each chunk loads on demand the first time its screen is opened.
const HiveGame = lazy(() => import("./games/Hive.jsx"));
const BinaryGame = lazy(() => import("./games/Binary.jsx"));
const GridlyGame = lazy(() => import("./games/Gridly.jsx"));
const MiniSudokuGame = lazy(() => import("./games/MiniSudoku.jsx"));
const GeoGame = lazy(() => import("./games/Geo.jsx"));
const ZoomGame = lazy(() => import("./games/Zoom.jsx"));
const AnimalRushGame = lazy(() => import("./games/AnimalRush.jsx"));
const Circles = lazy(() => import("./Circles.jsx"));
const Stats = lazy(() => import("./Stats.jsx"));
const Feedback = lazy(() => import("./Feedback.jsx"));
const ReleaseNotes = lazy(() => import("./ReleaseNotes.jsx"));
const AdminPlayers = lazy(() => import("./AdminPlayers.jsx"));
const AdminGames = lazy(() => import("./AdminGames.jsx"));
const AdminReports = lazy(() => import("./AdminReports.jsx"));
const Progress = lazy(() => import("./Progress.jsx"));
const Chat = lazy(() => import("./Chat.jsx"));
const Chats = lazy(() => import("./Chats.jsx"));
const AdminRewards = lazy(() => import("./AdminRewards.jsx"));
const Rewards = lazy(() => import("./Rewards.jsx"));
const OrganiserRewards = lazy(() => import("./OrganiserRewards.jsx"));
import { saveStats } from "./lib/saveStats.js";
import { supabase, supabaseReady } from "./lib/supabase.js";
import { useOnlinePlayers } from "./lib/useOnlinePlayers.js";
import { useGameConfig } from "./lib/useGameConfig.js";
import { usePresence } from "./lib/usePresence.js";
import { useOpenFeedbackCount } from "./lib/useOpenFeedbackCount.js";
import { useCompletedFeedbackCount } from "./lib/useCompletedFeedbackCount.js";
import { useNewTransfersCount } from "./lib/useNewTransfers.js";
import { useMyRedemptionUpdates } from "./lib/useMyRedemptionUpdates.js";
import { useOpenRewardRequestsCount } from "./lib/useOpenRewardRequestsCount.js";
import { useOrganiserAttentionCount } from "./lib/useOrganiserAttentionCount.js";
import { usePokes } from "./lib/pokes.js";
import { useUnreadMessages } from "./lib/useUnreadMessages.js";
import { useI18n } from "./lib/i18n.jsx";
import { applyThemePreference, cacheThemePreference } from "./lib/theme.js";
import { GAME_NAMES, GRIDLY_BRAND, HIVE_BRAND } from "./lib/gameBranding.jsx";
import { isNativePlatform } from "./lib/platform.js";
import { shouldLockAccountMenuScroll, shouldLockNativeDocumentScroll } from "./lib/nativeScrollLock.js";
import { refreshNativeNotificationState, reminderTimezoneChanged, startNativeNotificationListeners } from "./lib/nativeNotifications.js";
import { currentReleaseIdentity, hasUnseenRelease } from "./lib/releaseState.js";
import { organiserActionBadgeCount, rewardsUnreadBadgeCount } from "./lib/rewardBadge.js";

const GAME_COMPONENTS = {
  hive: { Component: HiveGame, label: HIVE_BRAND.name },
  binary: { Component: BinaryGame, label: GAME_NAMES.binary },
  gridly: { Component: GridlyGame, label: GRIDLY_BRAND.name },
  minisudoku: { Component: MiniSudokuGame, label: "Sudoku" },
  geo: { Component: GeoGame, label: "Geo" },
  zoom: { Component: ZoomGame, label: "Zoom" },
  animalrush: { Component: AnimalRushGame, label: "Animal Rush" },
};

function IncognitoIcon({ size = 24 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M8 13.5 11.2 5.8 16 8.2l4.8-2.4 3.2 7.7H8Z" fill="currentColor"/>
      <path d="M5.5 16.5h21" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round"/>
      <circle cx="10.5" cy="23" r="4.5" stroke="currentColor" strokeWidth="2.3"/>
      <circle cx="21.5" cy="23" r="4.5" stroke="currentColor" strokeWidth="2.3"/>
      <path d="M15 22.3c.7-.8 1.3-.8 2 0" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round"/>
    </svg>
  );
}

function AppShell() {
  const { t } = useI18n();
  const [active, setActive] = useState(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search);
    if (query.get("rush")) return "animalrush";
    return query.get("auth_return") === "profile" ? "profile" : null;
  }); // null | profile screens | a game id
  const [chatPlayer, setChatPlayer] = useState(null);
  const [chatReturn, setChatReturn] = useState(null);
  const [rewardRequestsReturn, setRewardRequestsReturn] = useState(null);
  const [circlesTarget, setCirclesTarget] = useState(null);
  const [scoreChallenge, setScoreChallenge] = useState(null);
  useEffect(() => {
    if (!isNativePlatform()) return undefined;
    const gameIsActive = shouldLockNativeDocumentScroll({
      native:true,
      active,
      scoreChallenge,
      gameIds:Object.keys(GAME_COMPONENTS),
    });
    document.body.classList.toggle("native-game-scroll-lock", gameIsActive);
    return () => document.body.classList.remove("native-game-scroll-lock");
  }, [active, scoreChallenge]);
  // Challenge mode needs an account to mean anything (once-per-day + history
  // are tied to a user) — default to it when logged in, otherwise practice
  // is the only real option.
  const [playMode, setPlayMode] = useState("challenge");
  // Private mode. null means the preference has not loaded yet; treating that
  // state as offline prevents a presence heartbeat leaking during startup.
  const [incognito, setIncognito] = useState(null);
  const [challengeScope, setChallengeScope] = useState({ type: "personal", id: null, name: t("home.myChallenge"), gameIds: null });
  const { loading, user, profile, profileLoading, signOut } = useAuth();
  useEffect(() => {
    if (!user?.id || !profile) {
      setIncognito(null);
      return undefined;
    }

    const key = `imbored-incognito-${user.id}`;
    // is_private is the setting; incognito_mode is kept in step with it so the
    // presence rules that already read it keep working. An account that was
    // incognito before the two were merged stays hidden until it opts back in.
    const serverValue = profile.is_private === true || profile.incognito_mode === true;
    setIncognito(serverValue);
    try {
      window.localStorage.setItem(key, String(serverValue));
    } catch {
      // Server state remains authoritative when storage is unavailable.
    }

    // Keep every tab in this browser aligned. Server-side RLS is the final
    // guard for other devices and for a tab that was suspended during this event.
    const onStorage = (event) => {
      if (event.key === key && (event.newValue === "true" || event.newValue === "false")) {
        setIncognito(event.newValue === "true");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [user?.id, profile?.is_private, profile?.incognito_mode]);

  async function toggleIncognito() {
    if (!user?.id || incognito === null) return;
    const previous = incognito;
    const next = !previous;
    const key = `imbored-incognito-${user.id}`;

    // Going private is not just "appear offline" — the database also drops you
    // from every circle you are on, and that is not undone by switching back.
    if (next && !window.confirm("Going private hides you from other players and removes you from your circles. You can turn it off again, but you would have to rejoin those circles. Continue?")) return;

    setIncognito(next);
    try {
      window.localStorage.setItem(key, String(next));
    } catch {
      // The server value still protects this and other sessions.
    }

    const { error } = await supabase
      .from("profiles")
      .update({ is_private: next, incognito_mode: next })
      .eq("id", user.id);

    if (error) {
      setIncognito(previous);
      try {
        window.localStorage.setItem(key, String(previous));
      } catch {
        // Nothing else to restore.
      }
      window.alert(`Couldn't change private mode: ${error.message}`);
    }
  }
  useLayoutEffect(() => {
    // Before the profile loads (or when signed out), keep whatever was last
    // cached locally instead of forcing "system" - main.jsx already applied
    // that cached value before this component ever mounted.
    if (!profile) return;
    const preference = profile.theme_preference || "system";
    applyThemePreference(preference);
    cacheThemePreference(preference);
  }, [profile]);
  useEffect(() => {
    if (!profile?.account_deleted_at) return;
    // A historical/deleted profile must never render the Login component
    // while its old Auth session is still active. Clear the local session
    // first so a fresh email, Google or passkey sign-in can start cleanly.
    void signOut();
  }, [profile?.account_deleted_at, signOut]);
  // profile.default_mode is a standing preference set in My Profile; it's
  // only meant to seed the FIRST session on a device. Once the player has
  // actually picked a mode here, that choice should survive a refresh
  // rather than snapping back to the profile default every time — so the
  // real last-used mode is cached locally per-user and takes priority.
  const appliedDefaultModeRef = useRef(false);
  useEffect(() => {
    if (appliedDefaultModeRef.current || !user?.id) return;
    let stored = null;
    try {
      stored = window.localStorage.getItem(`hive-play-mode-${user.id}`);
    } catch {
      // localStorage unavailable — fall through to the profile default below
    }
    if (stored === "practice" || stored === "challenge") {
      setPlayMode(stored);
      appliedDefaultModeRef.current = true;
    } else if (profile?.default_mode) {
      setPlayMode(profile.default_mode);
      appliedDefaultModeRef.current = true;
    }
  }, [user?.id, profile]);
  useEffect(() => {
    // Only persist once we've settled on a real initial value — otherwise
    // the very first render's "challenge" placeholder would overwrite a
    // stored preference before the effect above has had a chance to read it.
    if (!user?.id || !appliedDefaultModeRef.current) return;
    try {
      window.localStorage.setItem(`hive-play-mode-${user.id}`, playMode);
    } catch {
      // non-fatal — the choice just won't survive a refresh this time
    }
  }, [playMode, user?.id]);
  const players = useOnlinePlayers();
  const { config: gameConfig, refetch: refetchGameConfig } = useGameConfig();
  usePresence(
    ["hive", "binary", "gridly", "minisudoku", "geo", "zoom", "animalrush"].includes(active) ? active : null,
    active === "animalrush" ? "live" : playMode,
    incognito,
  );
  const openFeedbackCount = useOpenFeedbackCount(profile?.is_admin ? user?.id : undefined);
  const completedFeedbackCount = useCompletedFeedbackCount(profile?.is_admin ? undefined : user?.id);
  const newTransfersCount = useNewTransfersCount(user?.id);
  const myRedemptionUpdates = useMyRedemptionUpdates(user?.id);
  const isRewardManager = !!(profile?.is_admin || profile?.is_reward_steward);
  const openRewardRequestsCount = useOpenRewardRequestsCount(isRewardManager ? user?.id : undefined);
  const unreadMessages = useUnreadMessages(user?.id);
  const [sectionSignals, setSectionSignals] = useState({ whatsnew: false, circles: false });
  const [isCircleOrganiser, setIsCircleOrganiser] = useState(false);
  useEffect(() => {
    if (!supabaseReady || !user?.id) { setIsCircleOrganiser(false); return; }
    let cancelled = false;
    supabase.rpc("am_i_a_circle_organiser").then(({ data }) => { if (!cancelled) setIsCircleOrganiser(!!data); });
    return () => { cancelled = true; };
  }, [user?.id]);
  const organiserAttentionCount = useOrganiserAttentionCount(isCircleOrganiser ? user?.id : undefined);

  useEffect(() => {
    const openSafety = () => { setChatPlayer(null); setChatReturn(null); setActive("safety"); };
    window.addEventListener("open-account-safety", openSafety);
    return () => window.removeEventListener("open-account-safety", openSafety);
  }, []);

  function openSection(section) {
    setSectionSignals((current) => ({ ...current, [section]: false }));
    setActive(section);
    if (!user?.id || !supabaseReady) return;
    void supabase
      .from("user_section_views")
      .upsert({ user_id: user.id, section, viewed_at: new Date().toISOString() })
      .then(({ error }) => {
        if (error) console.error(`Unable to mark ${section} as viewed:`, error);
      });
  }

  function openCircles(target = null) {
    setCirclesTarget(target?.circleId ? target : null);
    openSection("circles");
  }

  useEffect(() => {
    if (!isNativePlatform()) return undefined;
    let cancelled = false;
    let cleanup = () => {};
    function navigateFromNotification(event) {
      if (event.detail?.screen === "circles") openCircles({ circleId:event.detail.circleId, challengeId:event.detail.challengeId });
      // A personal daily-game reminder has no Circle to open: it lands on Home
      // in challenge mode, which owns the personal daily games.
      if (event.detail?.screen === "home") { setPlayMode("challenge"); setActive(null); }
      if (event.detail?.screen === "chat" && event.detail.playerId) {
        void supabase.from("profiles").select("*").eq("id",event.detail.playerId).maybeSingle().then(({ data }) => {
          if (data) { setActive(null);setChatReturn(null);setChatPlayer(data); }
        });
      }
    }
    window.addEventListener("imbored:navigate", navigateFromNotification);
    void startNativeNotificationListeners(user?.id || null)
      .then((remove) => {
        if (cancelled) remove();
        else cleanup = remove;
      })
      .catch((error) => console.error("Unable to start native notification listeners:", error));

    function refreshReminders() {
      if (user?.id && document.visibilityState === "visible") {
        // A foreground refresh also rolls the 30-day horizon forward. The
        // persisted comparison makes timezone changes explicit and testable;
        // the same refresh picks up Circle edits/deletions even when unchanged.
        if (reminderTimezoneChanged(user.id)) console.info("Device timezone changed; rebuilding local reminders.");
        void refreshNativeNotificationState(user.id).catch((error) => console.error("Unable to refresh native reminders:", error));
      }
    }
    window.addEventListener("imbored:challenge-completed", refreshReminders);
    document.addEventListener("visibilitychange", refreshReminders);
    refreshReminders();
    return () => {
      cancelled = true;
      cleanup();
      window.removeEventListener("imbored:navigate", navigateFromNotification);
      window.removeEventListener("imbored:challenge-completed", refreshReminders);
      document.removeEventListener("visibilitychange", refreshReminders);
    };
  }, [user?.id]);

  async function openScoreChallenge(sourceStatId) {
    const { data,error } = await supabase.rpc("get_score_challenge", {
      target_source_stat_id:Number(sourceStatId),
    });
    if (error || !data) {
      window.alert(error?.message || "This score challenge is no longer available.");
      return;
    }
    if (data.completed_stat_id) {
      window.alert("You already completed this score challenge.");
      return;
    }
    setChatPlayer(null);
    setChatReturn(null);
    setScoreChallenge(data);
    setActive(data.game);
  }

  function openAccountSection(section, markViewed = false) {
    // Chat is rendered before the regular section routes. Clear it first so
    // an account-menu selection can actually replace the active conversation.
    setChatPlayer(null);
    setChatReturn(null);
    setRewardRequestsReturn(null);
    if (markViewed) {
      openSection(section);
      return;
    }
    setActive(section);
  }

  function closeAnimalRush() {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("rush")) {
        url.searchParams.delete("rush");
        window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }
    setActive(null);
  }

  useEffect(() => {
    if (!user?.id || !supabaseReady) return;
    let cancelled = false;
    (async () => {
      const [{ data: views }, { data: notes }, { data: requests }, { data: invitations }] = await Promise.all([
        supabase.from("user_section_views").select("section,viewed_at").eq("user_id", user.id),
        // Keep this bootstrap query compatible with databases that predate the
        // optional release-note visibility and soft-delete columns. The full
        // release-notes screen applies those filters when the columns exist.
        supabase.from("release_notes").select("created_at").order("created_at", { ascending:false }).limit(1),
        // RLS already limits this table to the requester and the circle owner.
        // Its schema uses user_id/requested_at (not requester_id/created_at).
        supabase.from("circle_join_requests").select("requested_at,decided_at,status,user_id,circle_id"),
        supabase.rpc("get_my_pending_circle_invitations")
      ]);
      if (cancelled) return;
      const vm = Object.fromEntries((views || []).map(v => [v.section, new Date(v.viewed_at).getTime()]));
      const latestNote = notes?.[0]?.created_at ? new Date(notes[0].created_at).getTime() : 0;
      const latestCircle = Math.max(
        0,
        ...(requests || []).map(r => new Date(r.decided_at || r.requested_at).getTime()),
        ...(invitations || []).map(i => new Date(i.created_at).getTime())
      );
      const releaseIdentity = await currentReleaseIdentity();
      if (cancelled) return;
      setSectionSignals({ whatsnew: hasUnseenRelease(releaseIdentity) || latestNote > (vm.whatsnew || 0), circles: latestCircle > (vm.circles || 0) });
    })();
    return () => { cancelled = true; };
  }, [user?.id]);

  if (supabaseReady) {
    if (loading) return <FullScreenMessage text={t("common.loading")} />;
    if (!user) return <Login />;
    if (profileLoading) return <FullScreenMessage text={t("common.loading")} />;
    if (!profile) return <ProfileSetup />; // mandatory first-time setup, no onDone — nothing to go back to yet
    if (profile.account_deleted_at) return <FullScreenMessage text="Signing out deleted account…" />;
    if (profile.is_blocked) return <BlockedAccount />;
  }

  const accountMenu = supabaseReady && profile ? (
    <AccountBadge
      profile={profile}
      onSignOut={signOut}
      onOpenProfile={() => openAccountSection("profile")}
      onOpenCircles={() => openAccountSection("circles", true)}
      onOpenChats={() => openAccountSection("chats")}
      onOpenStats={() => openAccountSection("stats")}
      onOpenFeedback={() => openAccountSection("feedback")}
      onOpenWhatsNew={() => openAccountSection("whatsnew", true)}
      onOpenAdminPlayers={() => openAccountSection("adminplayers")}
      onOpenAdminGames={() => openAccountSection("admingames")}
      onOpenAdminReports={() => openAccountSection("adminreports")}
      onOpenAdminRewards={() => openAccountSection("adminrewards")}
      onOpenRewardRequests={() => openAccountSection("rewardrequests")}
      onOpenOrganiserRewards={isCircleOrganiser ? () => openAccountSection("organiserrewards") : undefined}
      organiserAttentionCount={organiserAttentionCount}
      players={players}
      userId={user?.id}
      openFeedbackCount={openFeedbackCount}
      completedFeedbackCount={completedFeedbackCount}
      newTransfersCount={newTransfersCount}
      myRedemptionUpdates={myRedemptionUpdates}
      openRewardRequestsCount={openRewardRequestsCount}
      unreadMessages={unreadMessages}
      sectionSignals={sectionSignals}
      incognito={incognito === true}
      incognitoReady={incognito !== null}
      onToggleIncognito={toggleIncognito}
      onOpenChat={(player) => { setChatReturn(null); setChatPlayer(player); }}
    />
  ) : null;
  const showPrimaryNav = accountMenu && !chatPlayer && !scoreChallenge &&
    [null, "circles", "chats", "progress", "profile"].includes(active);
  const withAccountMenu = (content, overlay = null) => <>
    {content}
    {accountMenu}
    {showPrimaryNav && <BottomNavigation active={active} t={t}
      badges={{ circles: sectionSignals.circles ? 1 : 0, chats: unreadMessages.total }}
      onSelect={(id) => { if (id !== active) openAccountSection(id, id === "circles"); }} />}
    {overlay}
  </>;

  if (chatPlayer) {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Opening chat…" />}>
        <Chat
          currentUser={user}
          currentProfile={profile}
          peer={chatPlayer}
          onBack={() => { setChatPlayer(null); if (chatReturn === "chats" || chatReturn === "adminplayers") setActive(chatReturn); setChatReturn(null); }}
          onOpenScoreChallenge={openScoreChallenge}
        />
      </Suspense>
    );
  }


  if (active === "chats") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading chats…" />}>
        <Chats
          currentUser={user}
          currentProfile={profile}
          onBack={() => setActive(null)}
          onOpenChat={(player) => { setChatReturn("chats"); setChatPlayer(player); }}
          onOpenAdminReports={() => setActive("adminreports")}
          onOpenFeedback={() => setActive("feedback")}
          onOpenCircles={() => openSection("circles")}
        />
      </Suspense>
    );
  }

  if (active === "safety") {
    return withAccountMenu(<Page><PageHeader title={t("account.safetyTitle")} onBack={() => setActive(null)} /><AccountSafety /></Page>);
  }

  if (active === "profile") {
    return withAccountMenu(<ProfileSetup onDone={() => setActive(null)} onOpenCircles={() => openSection("circles")} />);
  }

  if (active === "circles") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <Circles
          onBack={() => { setCirclesTarget(null);setActive(null); }}
          initialCircleId={circlesTarget?.circleId}
          initialChallengeId={circlesTarget?.challengeId}
        />
      </Suspense>
    );
  }

  if (active === "stats") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <Stats onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "progress") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <Progress onBack={() => setActive(null)} onOpenRewards={() => { setRewardRequestsReturn("progress"); setActive("rewardrequests"); }} />
      </Suspense>
    );
  }

  if (active === "feedback") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <Feedback onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "whatsnew") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <ReleaseNotes onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "adminreports") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <AdminReports onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "adminplayers") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <AdminPlayers onBack={() => setActive(null)} onOpenPlayer={(player) => { setChatReturn("adminplayers"); setChatPlayer(player); }} />
      </Suspense>
    );
  }

  if (active === "admingames") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <AdminGames onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "adminrewards") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <AdminRewards onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "organiserrewards") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <OrganiserRewards onBack={() => setActive(null)} />
      </Suspense>
    );
  }

  if (active === "rewardrequests") {
    return withAccountMenu(
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <Rewards onBack={() => { setActive(rewardRequestsReturn === "progress" ? "progress" : null); setRewardRequestsReturn(null); }} />
      </Suspense>
    );
  }

  if (scoreChallenge) {
    const scoreGame = GAME_COMPONENTS[scoreChallenge.game];
    if (!scoreGame) {
      return <FullScreenMessage text="This score challenge is unavailable." />;
    }
    return (
      <ErrorBoundary key={`score-${scoreChallenge.id}`} onReset={() => { setScoreChallenge(null);setActive(null); }}>
        <Suspense fallback={<FullScreenMessage text="Opening score challenge…" />}>
          <ScoreChallengePlay
            Current={scoreGame.Component}
            challenge={scoreChallenge}
            userId={user?.id}
            onExit={() => { setScoreChallenge(null);setActive(null); }}
            hintCooldownConfig={gameConfig?.[scoreChallenge.game]}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (!active) {
    return withAccountMenu(
      <Home
        onSelect={(id) => {
          refetchGameConfig();
          setActive(id);
        }}
        playMode={supabaseReady ? playMode : "practice"}
        onPlayModeChange={supabaseReady ? setPlayMode : undefined}
        players={players}
        userId={user?.id}
        onOpenProgress={() => setActive("progress")}
        onOpenCircles={openCircles}
        challengeScope={challengeScope}
        onChallengeScopeChange={setChallengeScope}
      />,
      <NotificationPermissionPrompt userId={user?.id} />
    );
  }

  if (active === "animalrush") {
    return withAccountMenu(
      <ErrorBoundary key={active} onReset={closeAnimalRush}>
        <Suspense fallback={<FullScreenMessage text="Opening live room…" />}>
          <AnimalRushGame onExit={closeAnimalRush} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const { Component: Current, label } = GAME_COMPONENTS[active];
  const cfg = gameConfig?.[active];

  // Puzzle generation/rendering bugs in one game shouldn't be able to take
  // the whole app down — a reset here just drops the player back to Home
  // rather than forcing a full page reload.
  if (playMode === "challenge" && supabaseReady) {
    return (
      <ErrorBoundary key={active} onReset={() => setActive(null)}>
        <Suspense fallback={<FullScreenMessage text="Loading…" />}>
          <ChallengeGate
            gameId={active}
            gameLabel={label}
            GameComponent={Current}
            userId={user?.id}
            onExit={() => setActive(null)}
            onSwitchMode={() => setPlayMode("practice")}
            hintCooldownConfig={cfg}
            weekStartsOn={profile?.week_starts_on ?? 1}
            challengeScope={challengeScope}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary key={active} onReset={() => setActive(null)}>
      <Suspense fallback={<FullScreenMessage text="Loading…" />}>
        <PracticePlay
          Current={Current}
          gameId={active}
          gameLabel={label}
          userId={user?.id}
          onExit={() => setActive(null)}
          onSwitchMode={supabaseReady ? () => setPlayMode("challenge") : undefined}
          challengeScope={challengeScope}
          onChallengeScopeChange={setChallengeScope}
          hintCooldownConfig={cfg}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

function PracticePlay({ Current, gameId, gameLabel, userId, onExit, onSwitchMode, challengeScope, onChallengeScopeChange, hintCooldownConfig }) {
  const { t } = useI18n();
  const [savedStatId, setSavedStatId] = useState(null);
  const [rewardResult, setRewardResult] = useState(null);
  const [showChallengeChoice, setShowChallengeChoice] = useState(false);

  async function handleSolved(stats) {
    setSavedStatId(null);
    const res = await saveStats(stats);
    if (res?.data) {
      setSavedStatId(res.data.id);
      let reward = res.reward || null;
      let rewardError = res.rewardError || null;
      if (rewardError || !reward) {
        const retry = await supabase.rpc("award_game_points", { target_stat_id:res.data.id });
        reward = retry.data || reward;
        rewardError = retry.error || (reward ? null : rewardError);
      }
      setRewardResult(rewardError || !reward
        ? { completed:true,error:true,message:rewardError?.message || "Your result was saved, but its points status could not be confirmed.",eventId:Date.now() }
        : { ...reward,completed:true,eventId:Date.now() });
    } else {
      setRewardResult({
        completed:true,
        error:true,
        message:res?.error?.message || "Your result and points could not be saved.",
        eventId:Date.now(),
      });
    }
  }

  function switchToChallenge() {
    const circleDoesNotIncludeGame = challengeScope?.type === "circle"
      && !(challengeScope.gameIds || []).includes(gameId);
    if (circleDoesNotIncludeGame) {
      setShowChallengeChoice(true);
      return;
    }
    onSwitchMode?.();
  }

  function playPersonalChallenge() {
    onChallengeScopeChange?.({ type:"personal", circleId:null, circleName:null, gameIds:null });
    setShowChallengeChoice(false);
    onSwitchMode?.();
  }

  function chooseChallenge() {
    setShowChallengeChoice(false);
    onSwitchMode?.();
    onExit?.();
  }

  return (
    <div style={{ position: "relative" }}>
      <GameHomeButton onClick={onExit} />
      <Current
        userId={userId}
        onSolved={handleSolved}
        mode="practice"
        hintCooldownConfig={hintCooldownConfig}
        savedStatId={savedStatId}
        rewardResult={rewardResult}
      />
      {onSwitchMode && <ModePill mode="practice" onSwitch={switchToChallenge} />}
      {showChallengeChoice && (
        <div className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center p-4" style={{ background:"rgba(16,24,40,.48)" }}>
          <div className="w-full max-w-sm rounded-3xl p-5" style={{ background:"#fff", boxShadow:"0 24px 70px rgba(16,24,40,.24)" }}>
            <div className="text-3xl mb-2">👑</div>
            <h2 className="text-lg font-bold">{t("challenge.notIncluded", { game:gameLabel })}</h2>
            <p className="text-sm mt-1 mb-4" style={{ color:"rgba(27,33,41,.58)" }}>
              {t("challenge.notIncludedBody", { circle:challengeScope?.circleName || t("account.circles") })}
            </p>
            <button type="button" onClick={playPersonalChallenge} className="w-full rounded-full py-3 text-sm font-semibold text-white" style={{ background:"#2F6FED" }}>{t("challenge.playMine")}</button>
            <button type="button" onClick={chooseChallenge} className="w-full rounded-full py-3 mt-2 text-sm font-semibold" style={{ background:"rgba(16,24,40,.06)" }}>{t("challenge.chooseAnother")}</button>
            <button type="button" onClick={() => setShowChallengeChoice(false)} className="w-full py-2.5 mt-1 text-xs" style={{ color:"rgba(27,33,41,.48)" }}>{t("challenge.stayPractice")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function ScoreChallengePlay({ Current,challenge,userId,onExit,hintCooldownConfig }) {
  const [savedStatId,setSavedStatId] = useState(null);
  const [rewardResult,setRewardResult] = useState(null);
  const [saveError,setSaveError] = useState("");
  // null until the server tells us when this attempt's clock started. The board
  // stays hidden until then, otherwise re-entering would show a running zero
  // for a moment and hand back exactly the reset this is meant to prevent.
  const [elapsedAtStart,setElapsedAtStart] = useState(null);

  useEffect(() => {
    let cancelled = false;
    supabase.rpc("begin_challenge_attempt",{
      target_game:challenge.game,
      target_challenge_date:null,
      target_circle_challenge_id:null,
      target_score_challenge_id:Number(challenge.id),
    }).then(({ data,error }) => {
      if (cancelled) return;
      // A missing start should never lock someone out of a challenge they were
      // sent — fall back to a fresh clock.
      setElapsedAtStart(error || !data
        ? 0
        : Math.max(0,Math.floor((Date.now() - new Date(data).getTime())/1000)));
    });
    return () => { cancelled = true; };
  },[challenge.id,challenge.game]);

  async function handleSolved(stats) {
    setSaveError("");
    const saved = await saveStats({ ...stats,mode:"practice",challengeDate:null });
    if (!saved?.data) {
      setSaveError(saved?.error?.message || "Your score-challenge result could not be saved.");
      return saved;
    }
    setSavedStatId(saved.data.id);
    setRewardResult(saved.rewardError
      ? { completed:true,error:true,message:saved.rewardError.message,eventId:Date.now() }
      : { ...(saved.reward || {}),completed:true,eventId:Date.now() });
    const { error } = await supabase.rpc("complete_score_challenge", {
      target_challenge_id:Number(challenge.id),
      target_stat_id:saved.data.id,
    });
    if (error) {
      setSaveError(error.message || "Your result was saved, but the challenger could not be notified.");
    }
    return saved;
  }

  if (elapsedAtStart === null) {
    return (
      <div style={{ position:"relative" }}>
        <GameHomeButton onClick={onExit} />
        <p style={{ padding:"var(--space-8)",textAlign:"center",color:"var(--color-text-secondary)" }}>Starting…</p>
      </div>
    );
  }

  return (
    <div style={{ position:"relative" }}>
      <GameHomeButton onClick={onExit} />
      <Current
        userId={userId}
        onSolved={handleSolved}
        mode="challenge"
        forcedDayIdx={Number(challenge.day_index)}
        seed={challenge.seed}
        hintCooldownConfig={hintCooldownConfig}
        savedStatId={savedStatId}
        rewardResult={rewardResult}
        initialSeconds={elapsedAtStart}
        scoreToBeatSeconds={Number(challenge.scored_seconds ?? challenge.seconds)}
        scoreChallengerName={challenge.challenger_name}
      />
      {saveError && (
        <div className="fixed left-4 right-4 bottom-5 z-[130] mx-auto max-w-sm rounded-2xl p-3 text-xs font-semibold" role="alert" style={{ background:"var(--color-danger-bg)",border:"1px solid var(--color-danger-solid)",color:"var(--color-danger-text)" }}>
          {saveError}
        </div>
      )}
    </div>
  );
}

function organiserAttentionSeenKey(userId) {
  return `organiser-attention-seen-${userId || "anonymous"}`;
}

function readSeenOrganiserAttentionCount(userId) {
  if (typeof window === "undefined" || !userId) return 0;
  try {
    const saved = Number.parseInt(window.localStorage.getItem(organiserAttentionSeenKey(userId)) || "0", 10);
    return Number.isFinite(saved) ? Math.max(0, saved) : 0;
  } catch {
    return 0;
  }
}

function saveSeenOrganiserAttentionCount(userId, count) {
  if (typeof window === "undefined" || !userId) return;
  try {
    window.localStorage.setItem(organiserAttentionSeenKey(userId), String(Math.max(0, count)));
  } catch {
    // A blocked local store only means the acknowledgement lasts this session.
  }
}

function AccountBadge({ sectionSignals = {}, profile, onSignOut, onOpenProfile, onOpenCircles, onOpenChats, onOpenStats, onOpenFeedback, onOpenWhatsNew, onOpenAdminPlayers, onOpenAdminGames, onOpenAdminReports, onOpenAdminRewards, onOpenRewardRequests, onOpenOrganiserRewards, organiserAttentionCount = null, players, userId, openFeedbackCount = 0, completedFeedbackCount = 0, newTransfersCount = 0, myRedemptionUpdates = 0, openRewardRequestsCount = 0, unreadMessages = { total: 0, bySender: {} }, incognito = false, incognitoReady = true, onToggleIncognito, onOpenChat }) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [seenOrganiserAttentionCount, setSeenOrganiserAttentionCount] = useState(() => readSeenOrganiserAttentionCount(userId));
  const menuRef = useRef(null);
  const isAdmin = !!profile.is_admin;
  const feedbackBadgeCount = isAdmin ? openFeedbackCount : completedFeedbackCount;
  const resolvedOrganiserAttentionCount = organiserAttentionCount ?? 0;
  const unseenOrganiserAttentionCount = Math.max(0, resolvedOrganiserAttentionCount - seenOrganiserAttentionCount);
  const rewardUnreadCount = rewardsUnreadBadgeCount(myRedemptionUpdates);
  const organiserActionCount = organiserActionBadgeCount(resolvedOrganiserAttentionCount, openRewardRequestsCount);
  const totalNotifications = feedbackBadgeCount + newTransfersCount + rewardUnreadCount + openRewardRequestsCount + unseenOrganiserAttentionCount + unreadMessages.total
    + (sectionSignals.whatsnew ? 1 : 0) + (sectionSignals.circles ? 1 : 0);

  useEffect(() => {
    setSeenOrganiserAttentionCount(readSeenOrganiserAttentionCount(userId));
  }, [userId]);

  useEffect(() => {
    if (organiserAttentionCount === null) return;
    // Keep the acknowledgement aligned when an organiser actions an item. The
    // unresolved total remains visible beside Organise rewards, while only a
    // later increase is considered new enough to light up the account bubble.
    setSeenOrganiserAttentionCount((seen) => {
      const next = Math.min(seen, organiserAttentionCount);
      saveSeenOrganiserAttentionCount(userId, next);
      return next;
    });
  }, [organiserAttentionCount, userId]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    function closeFromOutside(event) {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    }
    function closeFromKeyboard(event) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", closeFromOutside);
    document.addEventListener("keydown", closeFromKeyboard);
    return () => {
      document.removeEventListener("pointerdown", closeFromOutside);
      document.removeEventListener("keydown", closeFromKeyboard);
    };
  }, [menuOpen]);

  useEffect(() => {
    const shouldLock = shouldLockAccountMenuScroll(menuOpen);
    document.body.classList.toggle("account-menu-scroll-lock", shouldLock);
    return () => document.body.classList.remove("account-menu-scroll-lock");
  }, [menuOpen]);

  const items = [
    { id:"profile", icon:User, label:t("account.myProfile"), onClick:onOpenProfile },
    { id:"safety", icon:Shield, label:t("account.safetyTitle"), onClick:() => window.dispatchEvent(new Event("open-account-safety")) },
    { id:"whatsnew", icon:Sparkles, label:t("account.whatsNew"), onClick:onOpenWhatsNew, badge:sectionSignals.whatsnew ? 1 : 0 },
    { id:"chats", icon:MessagesSquare, label:t("account.chats"), onClick:onOpenChats, badge:unreadMessages.total },
    { id:"feedback", icon:MessageSquare, label:t("account.feedback"), onClick:onOpenFeedback, badge:feedbackBadgeCount },
    { id:"stats", icon:BarChart3, label:t("account.stats"), onClick:onOpenStats },
    { id:"circles", icon:Users, label:t("account.circles"), onClick:onOpenCircles, badge:sectionSignals.circles ? 1 : 0 },
    { id:"rewardrequests", icon:Gift, label:t("account.rewardRequests"), onClick:onOpenRewardRequests, badge:rewardUnreadCount },
  ];
  if (onOpenOrganiserRewards) items.push({ id:"organiserrewards", icon:Gift, label:t("account.organiserRewards"), onClick:onOpenOrganiserRewards, badge:organiserActionCount });
  const adminItems = [];
  if (isAdmin) {
    adminItems.push({ id:"adminplayers", icon:Shield, label:t("common.players"), onClick:onOpenAdminPlayers });
    adminItems.push({ id:"admingames", icon:Grid3x3, label:t("common.games"), onClick:onOpenAdminGames });
    adminItems.push({ id:"adminreports", icon:Flag, label:t("common.reports"), onClick:onOpenAdminReports });
    adminItems.push({ id:"adminrewards", icon:Gift, label:t("common.rewardRules"), onClick:onOpenAdminRewards });
  }

  function openItem(item) {
    setMenuOpen(false);
    item.onClick?.();
  }

  function toggleMenu() {
    if (!menuOpen && organiserAttentionCount !== null) {
      setSeenOrganiserAttentionCount(organiserAttentionCount);
      saveSeenOrganiserAttentionCount(userId, organiserAttentionCount);
    }
    setMenuOpen(!menuOpen);
  }

  const accountBadge = (
    <div
      ref={menuRef}
      className="account-menu-dock"
      style={{
        position:"fixed",
        top:"max(var(--global-player-bubble-offset), env(safe-area-inset-top))",
        right:"max(var(--global-player-bubble-offset), env(safe-area-inset-right))",
        width:"var(--global-player-bubble-size)",
        display:"flex",
        flexDirection:"column",
        alignItems:"center",
        zIndex:200,
        pointerEvents:"auto",
        isolation:"isolate",
        transform:"translateZ(0)",
        WebkitTransform:"translateZ(0)",
      }}
    >
      {(menuOpen || incognito) && (
        <button
          type="button"
          onClick={onToggleIncognito}
          disabled={!incognitoReady}
          className={`nav-btn incognito-button grid place-items-center rounded-full${incognito ? " is-active" : ""}`}
          aria-label={incognito ? "Turn off private mode" : "Turn on private mode"}
          aria-pressed={incognito}
          title={incognito ? "Private — you are hidden from other players" : "Go private"}
          style={{
            position:"absolute",
            right:52,
            top:0,
            width:44,
            height:44,
            color:incognito ? "#334E7D" : "#303138",
            background:"linear-gradient(145deg,rgba(255,255,255,.94),rgba(225,230,240,.74))",
            backdropFilter:"blur(14px)",
            WebkitBackdropFilter:"blur(14px)",
            border:"1px solid rgba(255,255,255,.78)",
            boxShadow:incognito
              ? "inset 0 1px 0 rgba(255,255,255,.95),0 0 0 1px rgba(47,111,237,.24),0 9px 24px rgba(47,111,237,.20)"
              : "inset 0 1px 0 rgba(255,255,255,.95),0 8px 24px rgba(16,24,40,.12)",
          }}
        >
          <IncognitoIcon size={25}/>
        </button>
      )}
      <button
        type="button"
        onClick={toggleMenu}
        className="nav-btn grid place-items-center rounded-full"
        aria-label={t("account.open")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        style={{
          "--nav-glow":"rgba(47,111,237,.28)",
          "--nav-border":"rgba(47,111,237,.36)",
          width:"var(--global-player-bubble-size)",
          height:"var(--global-player-bubble-size)",
          background:"var(--color-surface)",
          backdropFilter:"blur(12px)",
          border:menuOpen ? "2px solid var(--color-primary-subtle-border)" : "1px solid var(--color-border)",
          boxShadow:"var(--shadow-menu)",
          fontSize:22,
          touchAction:"manipulation",
          WebkitTapHighlightColor:"transparent",
        }}
      >
        {profile.icon || "🙂"}
      </button>

      {isAdmin && (
        <span
          className="absolute grid place-items-center rounded-full"
          title={t("common.admin")}
          style={{ left:-3, bottom:-2, width:16, height:16, background:"#D9AE58", color:"#fff", border:"2px solid #F1F3F7", fontSize:9 }}
        >
          ★
        </span>
      )}
      {totalNotifications > 0 && (
        <span
          className="absolute grid place-items-center rounded-full"
          title={newTransfersCount > 0 ? t("account.newPoints") : t("account.updates")}
          style={{ top:-5, right:-5, minWidth:19, height:19, padding:"0 4px", background:"#7C3AED", color:"#fff", border:"2px solid #F1F3F7", fontSize:9, fontWeight:800 }}
        >
          {totalNotifications > 9 ? "9+" : totalNotifications}
        </span>
      )}

      {menuOpen && (
        <div
          role="menu"
          className="absolute right-0 mt-3 overflow-hidden"
          style={{
            width:"min(286px, calc(100vw - 32px))",
            maxHeight:"calc(100dvh - max(80px, env(safe-area-inset-top)) - 16px)",
            overflowY:"auto",
            background:"rgba(255,255,255,.98)",
            border:"1px solid rgba(16,24,40,.10)",
            borderRadius:22,
            boxShadow:"0 24px 64px rgba(16,24,40,.20)",
            backdropFilter:"blur(18px)",
            WebkitBackdropFilter:"blur(18px)",
            WebkitOverflowScrolling:"touch",
            overscrollBehavior:"contain",
            touchAction:"pan-y",
          }}
        >
          <button type="button" onClick={() => openItem({ onClick:onOpenProfile })} className="w-full flex items-center gap-3 p-4 text-left" style={{ background:"linear-gradient(135deg,rgba(47,111,237,.08),rgba(139,92,246,.05))" }}>
            <span className="grid place-items-center rounded-2xl text-2xl" style={{ width:48, height:48, background:"#fff", boxShadow:"0 5px 16px rgba(16,24,40,.08)" }}>{profile.icon || "🙂"}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold truncate" style={{ color:"#1B2129" }}>{profile.name}</span>
              <span className="block text-[11px] mt-0.5 truncate" style={{ color:"rgba(27,33,41,.48)" }}>{profile.mood || t("account.myProfile")}</span>
            </span>
            {isAdmin && <span className="rounded-full px-2 py-1 text-[9px] font-bold" style={{ background:"#FFF4CF", color:"#8A6511" }}>{t("common.admin")}</span>}
          </button>

          <div className="p-2">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                onClick={() => openItem(item)}
                className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left"
                style={{ color:"#1B2129", background:item.badge ? "rgba(124,58,237,.055)" : "transparent" }}
              >
                <span className="grid place-items-center rounded-lg" style={{ width:30, height:30, background:"rgba(16,24,40,.055)", color:"rgba(27,33,41,.72)" }}><item.icon size={15}/></span>
                <span className="flex-1 text-xs font-semibold">{item.label}</span>
                {!!item.badge && <span className="grid place-items-center rounded-full text-[9px] font-bold" style={{ minWidth:20, height:20, padding:"0 5px", background:"#7C3AED", color:"#fff" }}>{item.badge > 9 ? "9+" : item.badge}</span>}
              </button>
            ))}
          </div>

          {adminItems.length > 0 && (
            <div className="px-2 pb-2">
              <div className="mx-2 mb-2 border-t" style={{ borderColor:"rgba(16,24,40,.08)" }}/>
              <div className="px-3 pb-1 text-[9px] font-bold uppercase tracking-[.14em]" style={{ color:"rgba(27,33,41,.35)" }}>{t("account.adminTools")}</div>
              {adminItems.map((item) => (
                <button key={item.id} type="button" role="menuitem" onClick={() => openItem(item)} className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left" style={{ color:"#76580E" }}>
                  <span className="grid place-items-center rounded-lg" style={{ width:30, height:30, background:"rgba(217,174,88,.14)" }}><item.icon size={15}/></span>
                  <span className="text-xs font-semibold">{item.label}</span>
                </button>
              ))}
            </div>
          )}

          <div className="p-2 border-t" style={{ borderColor:"rgba(16,24,40,.08)" }}>
            <button type="button" role="menuitem" onClick={() => openItem({ onClick:onSignOut })} className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left" style={{ color:"#B5433A" }}>
              <span className="grid place-items-center rounded-lg" style={{ width:30, height:30, background:"rgba(181,67,58,.08)" }}><LogOut size={15}/></span>
              <span className="text-xs font-semibold">{t("common.signOut")}</span>
            </button>
          </div>
        </div>
      )}

      {!menuOpen && (
        <div className="account-online-bubble" style={{ position:"absolute", top:"calc(var(--global-player-bubble-size) + var(--global-player-bubble-gap))", left:"50%", transform:"translateX(-50%)" }}>
          <OnlineWidget players={players} userId={userId} myName={profile.name} onOpenChat={onOpenChat} unreadBySender={unreadMessages.bySender} />
        </div>
      )}
    </div>
  );

  // Chat uses full-screen blurred compositor layers on iOS. Rendering this
  // global control at document.body keeps Safari from placing those layers
  // above the account button during touch hit-testing.
  return typeof document === "undefined"
    ? accountBadge
    : createPortal(accountBadge, document.body);
}

function FullScreenMessage({ text }) {
  return (
    <div style={{ background: "#F1F3F7", minHeight: "100vh" }} className="flex items-center justify-center">
      <span style={{ color: "#1B2129", opacity: 0.5 }} className="text-sm">{text}</span>
    </div>
  );
}

const NAV_BTN_STYLE = `
  .nav-btn {
    transition: transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.18s ease, background 0.18s ease, border-color 0.18s ease;
  }
  @media (hover: hover) and (pointer: fine) {
    .nav-btn:hover {
      transform: translateY(-2px) scale(1.08);
      box-shadow: 0 8px 18px var(--nav-glow, rgba(16,24,40,0.18));
      border-color: var(--nav-border, rgba(16,24,40,0.12)) !important;
      background: #FFFFFF !important;
    }
  }
  .nav-btn:active {
    transform: scale(0.92);
    transition-duration: 0.08s;
  }
  .incognito-button:hover {
    color: #334E7D !important;
    background: linear-gradient(145deg,rgba(255,255,255,.98),rgba(231,236,247,.82)) !important;
    border-color: rgba(255,255,255,.88) !important;
  }
  .incognito-button.is-active,
  .incognito-button.is-active:hover {
    color: #334E7D !important;
    background: linear-gradient(145deg,rgba(255,255,255,.96),rgba(216,228,250,.78)) !important;
    border-color: rgba(255,255,255,.88) !important;
    box-shadow: inset 0 1px 0 rgba(255,255,255,.98),0 0 0 1px rgba(47,111,237,.26),0 9px 24px rgba(47,111,237,.22) !important;
  }
  @media (prefers-color-scheme: dark) and (hover: hover) and (pointer: fine) {
    .nav-btn:hover {
      color: #f4f7fb !important;
      background: linear-gradient(160deg, rgba(78,94,118,.98), rgba(31,41,56,.98)) !important;
      border-color: rgba(255,255,255,.22) !important;
    }
    .incognito-button:hover,
    .incognito-button.is-active,
    .incognito-button.is-active:hover {
      color: #dce8ff !important;
      background: linear-gradient(145deg,rgba(72,91,122,.94),rgba(31,42,58,.98)) !important;
      border-color: rgba(142,178,255,.34) !important;
    }
  }
`;

function PokeLayer() {
  const { user } = useAuth();
  const { poke, dismiss } = usePokes(supabaseReady ? user?.id : undefined);
  return <PokeOverlay poke={poke} onDismiss={dismiss} />;
}

function AccountTermsBoundary() {
  const { user, profile, loading, profileLoading } = useAuth();
  // Account restrictions take precedence over acceptance, including cached sessions.
  if (!supabaseReady || loading || profileLoading || !user || profile?.is_blocked || profile?.account_deleted_at) return <AppShell />;
  return <TermsGate key={user.id}><AppShell /><PokeLayer /><SafetyNotice /></TermsGate>;
}

export default function App() {
  useEffect(() => {
    console.log("[REPLAY HOME] normal App mounted");
  }, []);

  return (
    <AuthProvider>
      <style>{NAV_BTN_STYLE}</style>
      <AccountTermsBoundary />
    </AuthProvider>
  );
}
