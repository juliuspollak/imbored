const REMINDER_TIMES = {
  morning:{ hour:9, minute:0 },
  afternoon:{ hour:15, minute:0 },
  evening:{ hour:19, minute:0 },
};

// iOS permits only a bounded number of pending local notifications. Keep this
// layer as a rolling convenience fallback; Phase 3 server push is responsible
// for authoritative long-range delivery.
const LOCAL_REMINDER_HORIZON_DAYS = 30;

function parseLocalCalendarDate(dateString, hour = 12, minute = 0) {
  const [year, month, day] = String(dateString).split("-").map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function localCalendarDate(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function reminderIdForDate(dateString) {
  return Number(String(dateString).replaceAll("-", ""));
}

function reminderHorizonEnd(now = new Date(), days = LOCAL_REMINDER_HORIZON_DAYS) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  end.setDate(end.getDate() + days);
  return localCalendarDate(end);
}

function buildDailyReminderCandidates({ rounds = [], completed = [], period = "off", now = new Date() }) {
  const time = REMINDER_TIMES[period];
  if (!time) return [];
  const completedKeys = new Set(completed.map((item) => `${item.circle_challenge_id}:${item.challenge_date}`));
  const firstIncompleteByDate = new Map();
  [...rounds]
    .sort((a, b) => String(a.challenge_date).localeCompare(String(b.challenge_date)) || Number(a.challenge_id) - Number(b.challenge_id))
    .forEach((round) => {
      const key = `${round.challenge_id}:${round.challenge_date}`;
      if (!completedKeys.has(key) && !firstIncompleteByDate.has(round.challenge_date)) firstIncompleteByDate.set(round.challenge_date, round);
    });
  const horizonEnd = reminderHorizonEnd(now);
  return [...firstIncompleteByDate.entries()].filter(([date]) => date <= horizonEnd).map(([date, round]) => ({
    id:reminderIdForDate(date),
    date,
    at:parseLocalCalendarDate(date, time.hour, time.minute),
    round,
  })).filter((item) => item.at > now);
}

// A round missed yesterday is still ranked for the whole of today: the server
// keeps the occurrence playable until (round date + 2) Circle-local midnight.
// The catch-up reminder reuses today's wall-clock slot so it never invents a
// new time, and it carries an offset id so it cannot collide with the routine
// reminder already scheduled for today.
const CATCHUP_REMINDER_ID_OFFSET = 50000000;

function catchupReminderIdForDate(dateString) {
  return reminderIdForDate(dateString) + CATCHUP_REMINDER_ID_OFFSET;
}

function buildCatchupReminderCandidates({ rounds = [], completed = [], period = "off", now = new Date() }) {
  const time = REMINDER_TIMES[period];
  if (!time) return [];
  const yesterday = localCalendarDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), time.hour, time.minute, 0, 0);
  if (at <= now) return [];
  const completedKeys = new Set(completed.map((item) => `${item.circle_challenge_id}:${item.challenge_date}`));
  const missed = [...rounds]
    .filter((round) => String(round.challenge_date) === yesterday && !completedKeys.has(`${round.challenge_id}:${round.challenge_date}`))
    .sort((a, b) => Number(a.challenge_id) - Number(b.challenge_id));
  if (!missed.length) return [];
  return [{
    id:catchupReminderIdForDate(yesterday),
    date:yesterday,
    at,
    round:missed[0],
    missedCount:missed.length,
  }];
}

// One reminder per wall-clock slot: when today already has a routine reminder,
// the missed round is folded into that notification instead of asking iOS for a
// second notification at the identical moment.
function planDailyReminders({ rounds = [], completed = [], period = "off", now = new Date() }) {
  const reminders = buildDailyReminderCandidates({ rounds, completed, period, now });
  const catchups = buildCatchupReminderCandidates({ rounds, completed, period, now });
  const today = localCalendarDate(now);
  const missedCount = catchups.reduce((total, item) => total + (item.missedCount || 1), 0);
  const foldedIntoRoutine = catchups.length > 0 && reminders.some((item) => item.date === today);
  return {
    reminders: foldedIntoRoutine
      ? reminders.map((item) => (item.date === today ? { ...item, missedCount } : item))
      : reminders,
    catchups: foldedIntoRoutine ? [] : catchups,
  };
}

export { CATCHUP_REMINDER_ID_OFFSET, LOCAL_REMINDER_HORIZON_DAYS, REMINDER_TIMES, buildCatchupReminderCandidates, buildDailyReminderCandidates, catchupReminderIdForDate, localCalendarDate, parseLocalCalendarDate, planDailyReminders, reminderHorizonEnd, reminderIdForDate };

