import { PushNotifications } from "@capacitor/push-notifications";
import { LocalNotifications } from "@capacitor/local-notifications";
import { isNativePlatform } from "./platform.js";
import { supabase, supabaseReady } from "./supabase.js";
import { addCalendarDays, calendarDateInZone, planDailyReminders, reminderHorizonEnd } from "./notificationSchedule.js";
import { notificationNavigation } from "./notificationNavigation.js";
import { hasReminderTimezoneChanged } from "./notificationTimezone.js";
import { GAME_NAMES } from "./gameBranding.jsx";

const INSTALLATION_KEY = "imbored-native-installation-id";
// Kept as-is on purpose: devices already carrying scheduled reminders use this
// kind, and renaming it would strand them as un-cancellable notifications. It
// covers the Circle and personal daily reminders both.
const LOCAL_REMINDER_KIND = "circle-daily-reminder";
// Mirrors Home.jsx's GAME_META challenge defaults for a database that has not
// been configured through the admin screen yet, so the reminder never offers a
// game the app would not show as a daily game today.
const PERSONAL_DEFAULT_GAMES = ["hive", "binary", "gridly", "minisudoku", "geo", "zoom"];
const REMINDER_TIMEZONE_KEY_PREFIX = "imbored-reminder-timezone";
let activeUserId = null;
let listenersPromise = null;
let reminderSyncVersion = 0;

function installationId() {
  try {
    let value = window.localStorage.getItem(INSTALLATION_KEY);
    if (!value) {
      value = globalThis.crypto?.randomUUID?.() || `ios-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      window.localStorage.setItem(INSTALLATION_KEY, value);
    }
    return value;
  } catch (error) {
    console.error("Unable to access the native notification installation identifier:", error);
    return null;
  }
}

function currentTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function reminderTimezoneKey(userId) {
  return `${REMINDER_TIMEZONE_KEY_PREFIX}-${userId}`;
}

function reminderTimezoneChanged(userId, timezone = currentTimezone()) {
  try {
    return hasReminderTimezoneChanged(window.localStorage.getItem(reminderTimezoneKey(userId)), timezone);
  } catch {
    return true;
  }
}

function rememberReminderTimezone(userId, timezone = currentTimezone()) {
  try { window.localStorage.setItem(reminderTimezoneKey(userId), timezone); } catch { /* foreground refresh remains the fallback */ }
}

function dispatchNotificationNavigation(data) {
  const detail = notificationNavigation(data);
  if (detail) window.dispatchEvent(new CustomEvent("imbored:navigate", { detail }));
}

async function registerDeviceToken(token) {
  if (!activeUserId || !supabaseReady || !token) return;
  const nativeInstallationId = installationId();
  if (!nativeInstallationId) return;
  try {
    const registration = {
      installation_id_in:nativeInstallationId,
      platform_in:"ios",
      device_token_in:token,
      timezone_in:currentTimezone(),
      apns_environment_in:import.meta.env.VITE_APNS_ENVIRONMENT === "sandbox" ? "sandbox" : "production",
    };
    let { error } = await supabase.rpc("register_native_push_device",registration);
    // Keeps Phase 1/2 registration working while the reviewed Phase 3
    // migration is intentionally waiting to be applied.
    if (error && /register_native_push_device|schema cache|function/i.test(error.message || "")) {
      const { apns_environment_in:unused,...legacyRegistration }=registration;
      ({ error }=await supabase.rpc("register_native_push_device",legacyRegistration));
    }
    if (error) console.error("Unable to register this device for notifications:", error.message);
  } catch (error) {
    console.error("Unable to register this device for notifications:", error);
  }
}

async function unregisterNativeDevice() {
  if (!isNativePlatform() || !supabaseReady) return;
  const nativeInstallationId = installationId();
  if (!nativeInstallationId) return;
  const { error } = await supabase.rpc("unregister_native_push_device", { installation_id_in:nativeInstallationId });
  if (error) throw error;
}

async function registerForPushIfGranted() {
  if (!activeUserId) return;
  const permission = await PushNotifications.checkPermissions();
  if (permission.receive === "granted") await PushNotifications.register();
}

async function startNativeNotificationListeners(userId) {
  if (!isNativePlatform()) return () => {};
  activeUserId = userId || null;
  if (!listenersPromise) {
    listenersPromise = Promise.all([
      PushNotifications.addListener("registration", ({ value }) => { void registerDeviceToken(value); }),
      PushNotifications.addListener("registrationError", (error) => console.error("Native notification registration failed:", error?.error || error)),
      PushNotifications.addListener("pushNotificationReceived", (notification) => {
        window.dispatchEvent(new CustomEvent("imbored:notification-received", { detail:notification }));
      }),
      PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => dispatchNotificationNavigation(notification?.data)),
      LocalNotifications.addListener("localNotificationActionPerformed", ({ notification }) => dispatchNotificationNavigation(notification?.extra)),
    ]);
  }
  await listenersPromise;
  try {
    await registerForPushIfGranted();
  } catch (error) {
    console.error("Unable to refresh native push registration:", error);
  }
  return () => { if (activeUserId === userId) activeUserId = null; };
}

async function nativePermissionStatus() {
  if (!isNativePlatform()) return { native:false, receive:"unavailable" };
  try {
    const push = await PushNotifications.checkPermissions();
    return { native:true, receive:push.receive };
  } catch (error) {
    return { native:true, receive:"unavailable", error };
  }
}

async function enableNativeNotifications() {
  if (!isNativePlatform()) return { granted:false, reason:"unavailable" };
  try {
    let push = await PushNotifications.checkPermissions();
    if (push.receive === "prompt" || push.receive === "prompt-with-rationale") push = await PushNotifications.requestPermissions();
    if (push.receive !== "granted") return { granted:false, reason:push.receive };
    await PushNotifications.register();
    let local = await LocalNotifications.checkPermissions();
    if (local.display !== "granted") local = await LocalNotifications.requestPermissions();
    if (local.display !== "granted") return { granted:false, reason:local.display };
    return { granted:true };
  } catch (error) {
    console.error("Unable to enable native notifications:", error);
    return { granted:false, reason:"unavailable", error };
  }
}

async function loadNotificationPreferences(userId) {
  const defaults = { circle_challenges_enabled:true, daily_reminder_period:"off", competition_updates_enabled:true, timezone:currentTimezone() };
  if (!supabaseReady || !userId) return defaults;
  const { data, error } = await supabase.from("notification_preferences").select("*").eq("user_id", userId).maybeSingle();
  if (error) return { ...defaults, loadError:error.message };
  return { ...defaults, ...(data || {}) };
}

async function saveNotificationPreferences(userId, preferences) {
  const payload = {
    user_id:userId,
    circle_challenges_enabled:!!preferences.circle_challenges_enabled,
    daily_reminder_period:preferences.daily_reminder_period,
    competition_updates_enabled:!!preferences.competition_updates_enabled,
    timezone:currentTimezone(),
    updated_at:new Date().toISOString(),
  };
  const { data, error } = await supabase.from("notification_preferences").upsert(payload).select().single();
  if (!error) {
    try {
      await syncDailyChallengeReminders(userId, data);
    } catch (syncError) {
      // The preference is saved server-side even if iOS scheduling is
      // temporarily unavailable. Foreground refresh will retry it later.
      console.error("Unable to apply daily challenge reminders:", syncError);
    }
  }
  return { data, error };
}

async function cancelDailyChallengeReminders() {
  if (!isNativePlatform()) return;
  try {
    const pending = await LocalNotifications.getPending();
    const reminders = pending.notifications.filter((item) => item.extra?.kind === LOCAL_REMINDER_KIND).map(({ id }) => ({ id }));
    if (reminders.length) await LocalNotifications.cancel({ notifications:reminders });
  } catch (error) {
    console.error("Unable to cancel daily challenge reminders:", error);
  }
}

// Cancels every reminder that belongs to a calendar date: the Circle routine
// reminder, the personal daily-game reminder and any catch-up for a round that
// day. The calendar date is carried on the notification so this works without
// knowing which id range each kind used.
async function cancelDailyReminderForDate(dateString) {
  if (!isNativePlatform() || !dateString) return;
  try {
    const pending = await LocalNotifications.getPending();
    const reminders = pending.notifications
      .filter((item) => item.extra?.kind === LOCAL_REMINDER_KIND && String(item.extra?.challengeDate) === String(dateString))
      .map((item) => ({ id:item.id }));
    if (reminders.length) await LocalNotifications.cancel({ notifications:reminders });
  } catch (error) {
    console.error("Unable to cancel the completed challenge reminder:", error);
  }
}

// The games the app offers as personal daily games today, mirroring Home.jsx:
// a game_config row decides, and a game without one keeps its built-in default.
function personalEligibleGames(configRows = []) {
  const byId = new Map((configRows || []).map((row) => [row.game_id, row]));
  const ids = [...new Set([...PERSONAL_DEFAULT_GAMES, ...byId.keys()])];
  return ids
    .filter((id) => {
      const row = byId.get(id);
      return row ? (row.available && row.challenge_enabled) : PERSONAL_DEFAULT_GAMES.includes(id);
    })
    .sort((left, right) => {
      const leftOrder = byId.get(left)?.sort_order ?? PERSONAL_DEFAULT_GAMES.indexOf(left);
      const rightOrder = byId.get(right)?.sort_order ?? PERSONAL_DEFAULT_GAMES.indexOf(right);
      return leftOrder - rightOrder;
    })
    .map((id) => ({ id, name:GAME_NAMES[id] || id }));
}

// Everything the reminder plan needs comes from the server's own authorities:
// the Circle's timezone and per-round state/cutoff for Circle rounds, and the
// player's profile timezone for personal daily games. No device-local date is
// used to decide whether something is still playable.
async function loadReminderPlanInputs(userId) {
  const now = new Date();
  const [{ data:profile, error:profileError }, { data:configRows }, { data:activeChallenges, error:activeError }, { data:graceChallenges, error:graceError }] = await Promise.all([
    supabase.from("profiles").select("timezone").eq("id", userId).maybeSingle(),
    supabase.from("game_config").select("game_id,available,challenge_enabled,sort_order"),
    supabase.rpc("get_my_active_circle_challenges"),
    supabase.rpc("get_my_grace_circle_challenges"),
  ]);
  if (profileError || activeError || graceError) return { error:profileError || activeError || graceError };
  const playerTimeZone = profile?.timezone || "Australia/Sydney";
  const playerToday = calendarDateInZone(now, playerTimeZone);
  const through = reminderHorizonEnd(playerToday);
  const challenges = [...(activeChallenges || []), ...(graceChallenges || [])]
    .filter((item, index, all) => all.findIndex((candidate) => String(candidate.challenge_id) === String(item.challenge_id)) === index);
  const circleIds = [...new Set(challenges.map((item) => Number(item.circle_id)))];
  const [{ data:circleRows }, { data:completed, error:completedError }] = await Promise.all([
    circleIds.length ? supabase.from("circles").select("id,timezone").in("id", circleIds) : Promise.resolve({ data:[] }),
    supabase.from("game_stats").select("circle_challenge_id,challenge_date").eq("user_id", userId).not("circle_challenge_id", "is", null).gte("challenge_date", addCalendarDays(playerToday, -2)).lte("challenge_date", through),
  ]);
  if (completedError) return { error:completedError };
  const { data:personalRows, error:personalError } = await supabase.from("game_stats").select("game,challenge_date").eq("user_id", userId).eq("mode", "challenge").is("circle_challenge_id", null).gte("challenge_date", playerToday).lte("challenge_date", through);
  if (personalError) return { error:personalError };
  const timeZoneByCircle = new Map((circleRows || []).map((row) => [Number(row.id), row.timezone]));
  const statesByChallenge = await Promise.all(challenges.map(async (challenge) => {
    const { data:rounds, error } = await supabase.rpc("get_my_circle_challenge_round_states", { target_challenge_id:challenge.challenge_id });
    // A round whose state could not be read is left out rather than guessed at.
    return error ? [] : (rounds || []).map((round) => ({
      challenge_id:challenge.challenge_id,
      circle_id:challenge.circle_id,
      challenge_date:round.challenge_date,
      game:round.game,
      title:challenge.challenge_title,
      time_zone:timeZoneByCircle.get(Number(challenge.circle_id)) || null,
      round_state:round.round_state,
      closes_at:round.closes_at,
    }));
  }));
  return {
    now,
    playerTimeZone,
    rounds:statesByChallenge.flat(),
    completed:completed || [],
    personalGames:personalEligibleGames(configRows),
    personalCompleted:personalRows || [],
  };
}

async function syncDailyChallengeReminders(userId, preferences) {
  if (!isNativePlatform()) return;
  const syncVersion = ++reminderSyncVersion;
  if (!userId || preferences?.daily_reminder_period === "off") {
    await cancelDailyChallengeReminders();
    if (userId) rememberReminderTimezone(userId);
    return;
  }
  const permission = await LocalNotifications.checkPermissions();
  if (permission.display !== "granted") return;
  const inputs = await loadReminderPlanInputs(userId);
  if (inputs.error) {
    console.error("Unable to refresh daily challenge reminders:", inputs.error.message || inputs.error);
    return;
  }
  const { notifications } = planDailyReminders({
    rounds:inputs.rounds,
    completed:inputs.completed,
    period:preferences.daily_reminder_period,
    now:inputs.now,
    playerTimeZone:inputs.playerTimeZone,
    personalGames:inputs.personalGames,
    personalCompleted:inputs.personalCompleted,
    deviceTimeZone:currentTimezone(),
  });
  if (syncVersion !== reminderSyncVersion) return;
  await cancelDailyChallengeReminders();
  if (!notifications.length) {
    rememberReminderTimezone(userId);
    return;
  }
  await LocalNotifications.schedule({ notifications:notifications.map((item) => ({
    id:item.id,
    title:item.title,
    body:item.body,
    schedule:{ at:item.at, allowWhileIdle:true },
    extra:{ kind:LOCAL_REMINDER_KIND, ...item.extra },
  })) });
  rememberReminderTimezone(userId);
}

async function refreshNativeNotificationState(userId) {
  if (!userId || !isNativePlatform()) return;
  const preferences = await loadNotificationPreferences(userId);
  if (preferences.loadError) {
    console.error("Unable to load notification preferences:", preferences.loadError);
    return;
  }
  await syncDailyChallengeReminders(userId, preferences);
}

async function prepareNativeNotificationLogout() {
  if (!isNativePlatform()) return;
  activeUserId = null;
  reminderSyncVersion += 1;
  const results = await Promise.allSettled([
    cancelDailyChallengeReminders(),
    unregisterNativeDevice(),
  ]);
  for (const result of results) {
    if (result.status === "rejected") console.error("Unable to fully clean up native notifications during sign-out:", result.reason);
  }
}

export {
  enableNativeNotifications,
  cancelDailyReminderForDate,
  loadNotificationPreferences,
  nativePermissionStatus,
  prepareNativeNotificationLogout,
  refreshNativeNotificationState,
  reminderTimezoneChanged,
  saveNotificationPreferences,
  startNativeNotificationListeners,
  syncDailyChallengeReminders,
  unregisterNativeDevice,
};
