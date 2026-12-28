import { calendarDateInTimezone, resolveCalendarTimezone } from "./circleChallengeSchedule.js";

const REMINDER_TIMES = {
  morning:{ hour:9, minute:0 },
  afternoon:{ hour:15, minute:0 },
  evening:{ hour:19, minute:0 },
};

// iOS permits only a bounded number of pending local notifications. Keep this
// layer as a rolling convenience fallback; Phase 3 server push is responsible
// for authoritative long-range delivery.
const LOCAL_REMINDER_HORIZON_DAYS = 30;

// Reminder identifiers are YYYYMMDD integers so they stay stable across
// resyncs. The offsets keep the Circle, personal and catch-up ranges disjoint
// inside the 32-bit id iOS accepts: a date is ~20,000,000 (2026 ≈ 20,260,000),
// so Circle ids stay under 30M, personal start at 40M and catch-ups at 70M.
const PERSONAL_REMINDER_ID_OFFSET = 20000000;
const CATCHUP_REMINDER_ID_OFFSET = 50000000;
const CATCHUP_ID_STRIDE = 30000000;

function parseCalendarDate(dateString) {
  const [year, month, day] = String(dateString).split("-").map(Number);
  return { year, month, day };
}

function formatCalendarDate({ year, month, day }) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Pure calendar arithmetic: the date never passes through a device-local Date,
// so a daylight-saving transition cannot move it by a day.
function addCalendarDays(dateString, days) {
  const { year, month, day } = parseCalendarDate(dateString);
  const shifted = new Date(Date.UTC(year, month - 1, day + Number(days)));
  return formatCalendarDate({
    year:shifted.getUTCFullYear(),
    month:shifted.getUTCMonth() + 1,
    day:shifted.getUTCDate(),
  });
}

function calendarDateRange(startDate, days) {
  return Array.from({ length:days + 1 }, (unused, index) => addCalendarDays(startDate, index));
}

function parseLocalCalendarDate(dateString, hour = 12, minute = 0) {
  const [year, month, day] = String(dateString).split("-").map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function localCalendarDate(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

// Mirror of public.resolve_timezone() + (timestamp at time zone zone)::date.
// Every server-side eligibility decision is made in one of two zones: the
// Circle's for a Circle round and the player's profile zone for a personal
// daily game. Never the device's.
function calendarDateInZone(value, timeZone) {
  return calendarDateInTimezone(resolveCalendarTimezone(timeZone), value);
}

function zoneOffsetMs(instantMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23",
  }).formatToParts(new Date(instantMs));
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const wallClockAsUtc = Date.UTC(
    Number(value.year), Number(value.month) - 1, Number(value.day),
    Number(value.hour) % 24, Number(value.minute), Number(value.second),
  );
  return wallClockAsUtc - instantMs;
}

// The exact instant of a wall-clock time in a zone, mirroring the server's
// `(timestamp at time zone circle.timezone)`. Two passes so a transition day
// resolves against its own offset rather than the offset a day earlier; a
// nonexistent spring-forward wall clock lands after the gap, never a day out.
function zonedDateTimeToInstant(dateString, hour, minute, timeZone) {
  const zone = resolveCalendarTimezone(timeZone);
  const { year, month, day } = parseCalendarDate(dateString);
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const firstPass = target - zoneOffsetMs(target, zone);
  return new Date(target - zoneOffsetMs(firstPass, zone));
}

function formatClockTime(value, timeZone = null) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour:"numeric", minute:"2-digit",
    timeZone: timeZone ? resolveCalendarTimezone(timeZone) : undefined,
  }).format(date);
}

// The backend owns playability. A round it already reports as grace or final
// is not a routine reminder, and a round whose Circle-local cutoff has passed
// is not playable at all.
function roundIsPlayable(round, now = new Date()) {
  const closesAt = round.closes_at ? new Date(round.closes_at) : null;
  if (closesAt && !(closesAt > now)) return false;
  return round.round_state == null || ["scheduled", "open"].includes(round.round_state);
}

function circleRoutineMessage(round) {
  const title = String(round.title || "").trim();
  return {
    title:"Today’s Circle challenge",
    body: title ? `${title} is ready to play.` : "Your Circle challenge is ready to play.",
  };
}

function buildDailyReminderCandidates({ rounds = [], completed = [], period = "off", now = new Date(), timeZone = null }) {
  const time = REMINDER_TIMES[period];
  if (!time) return [];
  const completedKeys = new Set(completed.map((item) => `${item.circle_challenge_id}:${item.challenge_date}`));
  const horizonEnd = reminderHorizonEnd(calendarDateInZone(now, timeZone));
  const firstIncompleteByDate = new Map();
  [...rounds]
    .filter((round) => roundIsPlayable(round, now))
    .sort((a, b) => String(a.challenge_date).localeCompare(String(b.challenge_date)) || Number(a.challenge_id) - Number(b.challenge_id))
    .forEach((round) => {
      const key = `${round.challenge_id}:${round.challenge_date}`;
      if (!completedKeys.has(key) && !firstIncompleteByDate.has(round.challenge_date)) firstIncompleteByDate.set(round.challenge_date, round);
    });
  return [...firstIncompleteByDate.entries()]
    .filter(([date]) => date <= horizonEnd)
    .map(([date, round]) => {
      const zone = resolveCalendarTimezone(round.time_zone || timeZone);
      const message = circleRoutineMessage(round);
      return {
        id:reminderIdForDate(date),
        date,
        timeZone:zone,
        at:zonedDateTimeToInstant(date, time.hour, time.minute, zone),
        source:"circle",
        round,
        title:message.title,
        body:message.body,
        extra:{
          route:"daily_challenge",
          circleId:round.circle_id == null ? undefined : Number(round.circle_id),
          challengeId:Number(round.challenge_id),
          challengeDate:date,
        },
      };
    })
    .filter((item) => item.at > now);
}

// Personal daily games. A day's games stay eligible until every game the
// configuration still offers for challenges has a result filed against the
// player's own profile-local date — the same date validate_game_stat_actor()
// compares against through player_today().
function buildPersonalReminderCandidates({ games = [], completed = [], period = "off", now = new Date(), timeZone = null }) {
  const time = REMINDER_TIMES[period];
  if (!time || !games.length) return [];
  const zone = resolveCalendarTimezone(timeZone);
  const today = calendarDateInZone(now, zone);
  const completedByDate = new Map();
  completed.forEach((item) => {
    if (!item?.challenge_date) return;
    const finished = completedByDate.get(item.challenge_date) || new Set();
    finished.add(item.game);
    completedByDate.set(item.challenge_date, finished);
  });
  return calendarDateRange(today, LOCAL_REMINDER_HORIZON_DAYS).map((date) => {
    const finished = completedByDate.get(date) || new Set();
    const missing = games.filter((game) => !finished.has(game.id));
    const at = zonedDateTimeToInstant(date, time.hour, time.minute, zone);
    if (!missing.length || !(at > now)) return null;
    return {
      id:personalReminderIdForDate(date),
      date,
      timeZone:zone,
      at,
      source:"personal",
      missingGames:missing.map((game) => game.id),
      title:"Today’s daily games",
      body:missing.length === 1
        ? `${missing[0].name} is waiting today.`
        : `${missing[0].name} and ${missing.length - 1} more are waiting today.`,
      extra:{ route:"personal_challenge", challengeDate:date },
    };
  }).filter(Boolean);
}


function reminderIdForDate(dateString) {
  return Number(String(dateString).replaceAll("-", ""));
}

function personalReminderIdForDate(dateString) {
  return PERSONAL_REMINDER_ID_OFFSET + reminderIdForDate(dateString);
}

function catchupReminderIdForDate(dateString, index = 0) {
  return CATCHUP_REMINDER_ID_OFFSET + (Number(index) || 0) * CATCHUP_ID_STRIDE + reminderIdForDate(dateString);
}

function reminderHorizonEnd(todayDateString, days = LOCAL_REMINDER_HORIZON_DAYS) {
  return addCalendarDays(todayDateString, days);
}

// A missed Circle round is only chased when the backend itself still reports
// the round as `grace` and the Circle-local cutoff it publishes is in the
// future. Nothing here assumes a device-local "yesterday" or a midnight that
// belongs to the device: both the day and the deadline come from the round.
function buildCatchupReminderCandidates({ rounds = [], completed = [], period = "off", now = new Date(), timeZone = null, deviceTimeZone = null }) {
  const time = REMINDER_TIMES[period];
  if (!time) return [];
  const completedKeys = new Set(completed.map((item) => `${item.circle_challenge_id}:${item.challenge_date}`));
  const groups = new Map();
  rounds.forEach((round) => {
    if (round.round_state !== "grace") return;
    if (completedKeys.has(`${round.challenge_id}:${round.challenge_date}`)) return;
    const closesAt = round.closes_at ? new Date(round.closes_at) : null;
    if (!closesAt || !(closesAt > now)) return;
    const zone = resolveCalendarTimezone(round.time_zone || timeZone);
    const at = zonedDateTimeToInstant(calendarDateInZone(now, zone), time.hour, time.minute, zone);
    if (!(at > now) || at >= closesAt) return;
    const key = String(at.getTime());
    const group = groups.get(key) || { at, zone, rounds:[] };
    group.rounds.push(round);
    groups.set(key, group);
  });
  return [...groups.values()]
    .sort((a, b) => a.at - b.at)
    .map((group, index) => {
      const roundsByDate = [...group.rounds].sort((a, b) => String(a.challenge_date).localeCompare(String(b.challenge_date)) || Number(a.challenge_id) - Number(b.challenge_id));
      const first = roundsByDate[0];
      const closesAt = roundsByDate.reduce((latest, round) => {
        const value = new Date(round.closes_at);
        return !latest || value > latest ? value : latest;
      }, null);
      const clock = formatClockTime(closesAt, deviceTimeZone);
      const title = String(first.title || "").trim();
      return {
        id:catchupReminderIdForDate(first.challenge_date, index),
        date:first.challenge_date,
        timeZone:group.zone,
        at:group.at,
        source:"circle",
        round:first,
        missedCount:roundsByDate.length,
        closesAt,
        deadlineText:clock ? `Yesterday’s round is still ranked until ${clock}.` : "Yesterday’s round is still ranked.",
        title:"Last chance",
        body:clock
          ? (title ? `You missed yesterday in ${title}. Ranked play closes at ${clock}.` : `You missed yesterday’s round. Ranked play closes at ${clock}.`)
          : (title ? `You missed yesterday in ${title}. Ranked play is about to close.` : "You missed yesterday’s round. Ranked play is about to close."),
        extra:{
          route:"daily_challenge",
          circleId:first.circle_id == null ? undefined : Number(first.circle_id),
          challengeId:Number(first.challenge_id),
          challengeDate:first.challenge_date,
        },
      };
    });
}

// One notification per instant. When a Circle reminder and today's personal
// games land on the same moment the personal line joins the Circle body
// instead of asking iOS for a second notification at the identical time, and a
// missed round folds into the routine reminder the same way.
function planDailyReminders({
  rounds = [],
  completed = [],
  period = "off",
  now = new Date(),
  circleTimeZone = null,
  playerTimeZone = null,
  personalGames = [],
  personalCompleted = [],
  deviceTimeZone = null,
} = {}) {
  const reminders = buildDailyReminderCandidates({ rounds, completed, period, now, timeZone:circleTimeZone });
  const personal = buildPersonalReminderCandidates({ games:personalGames, completed:personalCompleted, period, now, timeZone:playerTimeZone });
  const catchups = buildCatchupReminderCandidates({ rounds, completed, period, now, timeZone:circleTimeZone, deviceTimeZone });
  const notifications = [];
  const byInstant = new Map();
  function place(item) {
    const key = String(item.at.getTime());
    const existing = byInstant.get(key);
    if (existing) return existing;
    const entry = { ...item };
    byInstant.set(key, entry);
    notifications.push(entry);
    return entry;
  }
  reminders.forEach((item) => { place(item); });
  personal.forEach((item) => {
    const existing = byInstant.get(String(item.at.getTime()));
    if (existing?.source === "circle") {
      existing.body = `${existing.body} ${item.body}`;
      existing.includesPersonal = true;
      return;
    }
    place(item);
  });
  catchups.forEach((item) => {
    const existing = byInstant.get(String(item.at.getTime()));
    if (existing?.source === "circle") {
      existing.body = `${existing.body} ${item.deadlineText}`;
      existing.missedCount = (existing.missedCount || 0) + item.missedCount;
      return;
    }
    place(item);
  });
  return {
    notifications:notifications.sort((a, b) => a.at - b.at),
    reminders,
    catchups:notifications.filter((item) => item.title === "Last chance"),
  };
}

export {
  CATCHUP_ID_STRIDE,
  CATCHUP_REMINDER_ID_OFFSET,
  LOCAL_REMINDER_HORIZON_DAYS,
  PERSONAL_REMINDER_ID_OFFSET,
  REMINDER_TIMES,
  addCalendarDays,
  buildCatchupReminderCandidates,
  buildDailyReminderCandidates,
  buildPersonalReminderCandidates,
  calendarDateInZone,
  catchupReminderIdForDate,
  formatClockTime,
  localCalendarDate,
  parseLocalCalendarDate,
  personalReminderIdForDate,
  planDailyReminders,
  reminderHorizonEnd,
  reminderIdForDate,
  roundIsPlayable,
  zonedDateTimeToInstant,
};

