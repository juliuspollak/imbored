import test from "node:test";
import assert from "node:assert/strict";
import {
  addCalendarDays,
  buildCatchupReminderCandidates,
  buildDailyReminderCandidates,
  buildPersonalReminderCandidates,
  calendarDateInZone,
  catchupReminderIdForDate,
  formatClockTime,
  parseLocalCalendarDate,
  personalReminderIdForDate,
  planDailyReminders,
  reminderHorizonEnd,
  reminderIdForDate,
  zonedDateTimeToInstant,
} from "./notificationSchedule.js";

const SYDNEY = "Australia/Sydney";
const LONDON = "Europe/London";
const PERSONAL_GAMES = [
  { id:"hive", name:"Hive" },
  { id:"binary", name:"Binary" },
  { id:"gridly", name:"Gridly" },
  { id:"minisudoku", name:"Sudoku" },
  { id:"geo", name:"Geo" },
  { id:"zoom", name:"Zoom" },
];

function round(overrides = {}) {
  return {
    challenge_id:1,
    circle_id:10,
    challenge_date:"2026-08-24",
    game:"hive",
    title:"Weekly Hive",
    time_zone:SYDNEY,
    round_state:"open",
    closes_at:"2026-08-26T14:00:00.000Z",
    ...overrides,
  };
}

test("daily reminders use local wall-clock periods without UTC date parsing", () => {
  const date = parseLocalCalendarDate("2026-08-24", 9);
  assert.deepEqual([date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours()], [2026,8,24,9]);
});

test("calendar dates move by whole days across a daylight-saving transition", () => {
  // Sydney springs forward on 2026-10-04; the calendar date still advances by one.
  assert.equal(addCalendarDays("2026-10-03", 1), "2026-10-04");
  assert.equal(addCalendarDays("2026-10-04", 1), "2026-10-05");
  assert.equal(addCalendarDays("2026-10-05", -1), "2026-10-04");
  assert.equal(addCalendarDays("2026-12-31", 1), "2027-01-01");
  assert.equal(reminderHorizonEnd("2026-08-23"), "2026-09-22");
});

test("a Circle-local wall clock resolves to the same instant the server's cutoff uses", () => {
  // Same instant public.circle_challenge_round_cutoff() produces for a round
  // dated 2026-08-28, i.e. (date + 2) at Circle-local midnight.
  assert.equal(zonedDateTimeToInstant("2026-08-30", 0, 0, SYDNEY).toISOString(), "2026-08-29T14:00:00.000Z");
  assert.equal(zonedDateTimeToInstant("2026-08-30", 0, 0, SYDNEY).toISOString(), new Date("2026-08-30T00:00:00+10:00").toISOString());
});

test("a day inside daylight saving keeps its own offset instead of the previous day's", () => {
  // 2026-10-05 is the first full AEDT day (+11); a naive single-offset guess
  // would land an hour late at 23:00Z the day before.
  assert.equal(zonedDateTimeToInstant("2026-10-05", 9, 0, SYDNEY).toISOString(), "2026-10-04T22:00:00.000Z");
  assert.equal(zonedDateTimeToInstant("2026-10-03", 9, 0, SYDNEY).toISOString(), "2026-10-02T23:00:00.000Z");
  assert.equal(zonedDateTimeToInstant("2026-10-05", 9, 0, LONDON).toISOString(), "2026-10-05T08:00:00.000Z");
});

test("an unusable timezone falls back to the app's server timezone rather than throwing", () => {
  assert.equal(zonedDateTimeToInstant("2026-08-24", 9, 0, "Not/AZone").toISOString(), zonedDateTimeToInstant("2026-08-24", 9, 0, SYDNEY).toISOString());
  assert.equal(calendarDateInZone(new Date("2026-08-23T23:30:00.000Z"), ""), "2026-08-24");
});

test("the authoritative day comes from the owning zone, not the device", () => {
  const instant = new Date("2026-08-23T22:30:00.000Z");
  assert.equal(calendarDateInZone(instant, SYDNEY), "2026-08-24");
  assert.equal(calendarDateInZone(instant, LONDON), "2026-08-23");
});

test("one routine Circle reminder per date, at the Circle's own wall clock", () => {
  const reminders = buildDailyReminderCandidates({
    period:"morning",
    now:new Date("2026-08-23T20:00:00.000Z"),
    rounds:[
      round({ challenge_id:2, challenge_date:"2026-08-24" }),
      round({ challenge_id:1, challenge_date:"2026-08-24", game:"zoom", title:"Sunday Zoom" }),
      round({ challenge_id:3, challenge_date:"2026-08-26", round_state:"scheduled" }),
    ],
  });
  assert.equal(reminders.length, 2);
  assert.equal(reminders[0].round.challenge_id, 1);
  assert.equal(reminders[0].date, "2026-08-24");
  // 9am in Sydney on the round's own date, whichever zone the device is in.
  assert.equal(reminders[0].at.toISOString(), "2026-08-23T23:00:00.000Z");
  assert.equal(reminders[1].at.toISOString(), "2026-08-25T23:00:00.000Z");
  assert.deepEqual(reminders[0].extra, { route:"daily_challenge", circleId:10, challengeId:1, challengeDate:"2026-08-24" });
});

test("a round the backend has already moved past is never reminded as today's game", () => {
  const now = new Date("2026-08-25T20:00:00.000Z");
  const rounds = [
    round({ challenge_date:"2026-08-24", round_state:"grace", closes_at:"2026-08-26T14:00:00.000Z" }),
    round({ challenge_id:2, challenge_date:"2026-08-22", round_state:"final", closes_at:"2026-08-24T14:00:00.000Z" }),
    round({ challenge_id:3, challenge_date:"2026-08-25", round_state:"open", closes_at:"2026-08-24T14:00:00.000Z" }),
  ];
  assert.deepEqual(buildDailyReminderCandidates({ period:"morning", now, rounds }), []);
});

test("completed Circle dates are skipped and Off schedules nothing", () => {
  const input = {
    now:new Date("2026-08-23T20:00:00.000Z"),
    rounds:[round({ challenge_id:7, challenge_date:"2026-08-24" })],
    completed:[{ circle_challenge_id:7, challenge_date:"2026-08-24" }],
  };
  assert.deepEqual(buildDailyReminderCandidates({ ...input, period:"evening" }), []);
  assert.deepEqual(buildDailyReminderCandidates({ ...input, completed:[], period:"off" }), []);
});

test("reminder identifiers stay stable calendar-date integers in disjoint ranges", () => {
  assert.equal(reminderIdForDate("2027-01-03"), 20270103);
  assert.equal(personalReminderIdForDate("2027-01-03"), 40270103);
  assert.equal(catchupReminderIdForDate("2026-08-22"), 70260822);
  assert.equal(catchupReminderIdForDate("2026-08-22", 1), 100260822);
  for (const id of [reminderIdForDate("2027-01-03"), personalReminderIdForDate("2027-01-03"), catchupReminderIdForDate("2027-01-03", 1)]) {
    assert.ok(Number.isSafeInteger(id) && id > 0 && id < 2 ** 31, `${id} must fit a 32-bit notification id`);
  }
});

test("the bounded horizon is the owning local day plus 30", () => {
  const now = new Date("2026-08-23T08:00:00.000Z");
  const reminders = buildDailyReminderCandidates({
    period:"morning",
    now,
    rounds:[
      round({ challenge_id:1, challenge_date:"2026-09-22", round_state:"scheduled" }),
      round({ challenge_id:2, challenge_date:"2026-09-23", round_state:"scheduled" }),
    ],
  });
  assert.deepEqual(reminders.map((item) => item.date), ["2026-09-22"]);
});

test("rolling the foreground date brings a previously out-of-range reminder into range without duplicates", () => {
  const rounds = [
    round({ challenge_id:2, challenge_date:"2026-09-23", round_state:"scheduled" }),
    round({ challenge_id:2, challenge_date:"2026-09-23", round_state:"scheduled" }),
  ];
  assert.equal(buildDailyReminderCandidates({ period:"morning", now:new Date("2026-08-23T08:00:00.000Z"), rounds }).length, 0);
  const refreshed = buildDailyReminderCandidates({ period:"morning", now:new Date("2026-08-24T08:00:00.000Z"), rounds });
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].date, "2026-09-23");
});



test("personal daily reminders cover every eligible game and stop once the day is finished", () => {
  const now = new Date("2026-08-23T20:00:00.000Z"); // 06:00 on 2026-08-24 in Sydney
  const all = buildPersonalReminderCandidates({ games:PERSONAL_GAMES, completed:[], period:"morning", now, timeZone:SYDNEY });
  assert.equal(all.length, 31, "today plus the 30-day horizon");
  assert.equal(all[0].date, "2026-08-24");
  assert.equal(all[0].at.toISOString(), "2026-08-23T23:00:00.000Z");
  assert.equal(all[0].title, "Today’s daily games");
  assert.equal(all[0].body, "Hive and 5 more are waiting today.");
  assert.deepEqual(all[0].missingGames, ["hive","binary","gridly","minisudoku","geo","zoom"]);
  assert.deepEqual(all[0].extra, { route:"personal_challenge", challengeDate:"2026-08-24" });
  assert.equal(all[0].id, personalReminderIdForDate("2026-08-24"));

  const almostDone = PERSONAL_GAMES.slice(0, 5).map((game) => ({ game:game.id, challenge_date:"2026-08-24" }));
  const oneLeft = buildPersonalReminderCandidates({ games:PERSONAL_GAMES, completed:almostDone, period:"morning", now, timeZone:SYDNEY });
  assert.equal(oneLeft[0].body, "Zoom is waiting today.");
  assert.deepEqual(oneLeft[0].missingGames, ["zoom"]);

  const finished = PERSONAL_GAMES.map((game) => ({ game:game.id, challenge_date:"2026-08-24" }));
  const tomorrow = buildPersonalReminderCandidates({ games:PERSONAL_GAMES, completed:finished, period:"morning", now, timeZone:SYDNEY });
  assert.equal(tomorrow[0].date, "2026-08-25");
  assert.equal(tomorrow.length, 30, "today's reminder is gone, tomorrow's remains");

  assert.deepEqual(buildPersonalReminderCandidates({ games:PERSONAL_GAMES, completed:[], period:"off", now, timeZone:SYDNEY }), []);
  assert.deepEqual(buildPersonalReminderCandidates({ games:[], completed:[], period:"morning", now, timeZone:SYDNEY }), []);
});

test("the personal reminder keeps the player's own morning even when the device sits elsewhere", () => {
  const now = new Date("2026-08-23T20:00:00.000Z"); // 21:00 in London, so today's 9am has passed
  const reminders = buildPersonalReminderCandidates({ games:PERSONAL_GAMES, completed:[], period:"morning", now, timeZone:LONDON });
  assert.equal(reminders[0].date, "2026-08-24");
  assert.equal(reminders[0].at.toISOString(), "2026-08-24T08:00:00.000Z"); // 09:00 BST
});

const GRACE_CLOSES_AT = "2026-08-23T14:00:00.000Z"; // (2026-08-22 + 2) at Sydney midnight
const graceRound = (overrides = {}) => round({
  challenge_date:"2026-08-22",
  round_state:"grace",
  closes_at:GRACE_CLOSES_AT,
  ...overrides,
});

test("a missed round is chased only while the server still reports grace before its own cutoff", () => {
  const now = new Date("2026-08-22T20:00:00.000Z"); // 06:00 on the grace day in Sydney
  const catchups = buildCatchupReminderCandidates({
    period:"morning",
    now,
    deviceTimeZone:SYDNEY,
    rounds:[
      graceRound(),
      graceRound({ challenge_id:2 }),
      round({ challenge_id:3, challenge_date:"2026-08-21", round_state:"final", closes_at:"2026-08-23T14:00:00.000Z" }),
    ],
  });
  assert.equal(catchups.length, 1);
  assert.equal(catchups[0].date, "2026-08-22");
  assert.equal(catchups[0].missedCount, 2);
  assert.equal(catchups[0].at.toISOString(), "2026-08-22T23:00:00.000Z", "9am Sydney on the grace day");
  assert.equal(catchups[0].closesAt.toISOString(), GRACE_CLOSES_AT, "the deadline is the round's own cutoff");
  assert.equal(catchups[0].id, catchupReminderIdForDate("2026-08-22"));
  assert.match(catchups[0].body, /Ranked play closes at /);
  assert.doesNotMatch(catchups[0].body, /midnight/i, "the copy never claims a deadline the backend did not publish");
  assert.ok(catchups[0].body.includes(formatClockTime(GRACE_CLOSES_AT, SYDNEY)));
});

test("no catch-up is invented for a round the backend does not call grace", () => {
  const now = new Date("2026-08-22T20:00:00.000Z");
  const base = { period:"morning", now };
  assert.equal(buildCatchupReminderCandidates({ ...base, rounds:[graceRound({ round_state:"open" })] }).length, 0);
  assert.equal(buildCatchupReminderCandidates({ ...base, rounds:[graceRound({ round_state:"final" })] }).length, 0);
  assert.equal(buildCatchupReminderCandidates({ ...base, rounds:[graceRound({ round_state:"scheduled" })] }).length, 0);
  assert.equal(buildCatchupReminderCandidates({ ...base, rounds:[graceRound({ closes_at:"2026-08-22T19:00:00.000Z" })] }).length, 0, "cutoff already passed");
  assert.equal(buildCatchupReminderCandidates({ ...base, rounds:[graceRound()], completed:[{ circle_challenge_id:1, challenge_date:"2026-08-22" }] }).length, 0);
  assert.equal(buildCatchupReminderCandidates({ ...base, period:"off", rounds:[graceRound()] }).length, 0);
  assert.equal(buildCatchupReminderCandidates({ ...base, now:new Date("2026-08-22T23:30:00.000Z"), rounds:[graceRound()] }).length, 0, "the reminder slot has passed");
});

test("the grace deadline follows the Circle across a daylight-saving change", () => {
  // Round dated 2026-10-03 has its grace day on 2026-10-04, which is 23 hours
  // long in Sydney. The cutoff is (date + 2) at Circle-local midnight = 13:00Z.
  const closesAt = "2026-10-04T13:00:00.000Z";
  const catchups = buildCatchupReminderCandidates({
    period:"morning",
    now:new Date("2026-10-03T20:00:00.000Z"),
    deviceTimeZone:SYDNEY,
    rounds:[round({ challenge_date:"2026-10-03", round_state:"grace", closes_at:closesAt })],
  });
  assert.equal(catchups.length, 1);
  assert.equal(catchups[0].at.toISOString(), "2026-10-03T22:00:00.000Z"); // 9am AEDT
  assert.equal(catchups[0].closesAt.toISOString(), closesAt);
});


test("a missed round folds into today's routine reminder at the same moment", () => {
  const rounds = [
    graceRound({ challenge_id:1 }),
    round({ challenge_id:1, challenge_date:"2026-08-23", round_state:"open", closes_at:"2026-08-25T14:00:00.000Z" }),
  ];
  const plan = planDailyReminders({ period:"morning", rounds, completed:[], now:new Date("2026-08-22T20:00:00.000Z"), deviceTimeZone:SYDNEY });
  assert.equal(plan.notifications.length, 1);
  assert.equal(plan.catchups.length, 0, "the missed round folds into today's reminder");
  assert.equal(plan.notifications[0].date, "2026-08-23");
  assert.equal(plan.notifications[0].missedCount, 1);
  assert.match(plan.notifications[0].body, /Weekly Hive is ready to play\. Yesterday’s round is still ranked until /);
});

test("a catch-up stands alone when there is no round scheduled today", () => {
  const plan = planDailyReminders({ period:"morning", rounds:[graceRound()], completed:[], now:new Date("2026-08-22T20:00:00.000Z"), deviceTimeZone:SYDNEY });
  assert.equal(plan.notifications.length, 1);
  assert.equal(plan.catchups.length, 1);
  assert.equal(plan.catchups[0].date, "2026-08-22");
  assert.equal(plan.catchups[0].title, "Last chance");
});

test("a Circle reminder and today's personal games share one notification", () => {
  const plan = planDailyReminders({
    period:"morning",
    now:new Date("2026-08-23T20:00:00.000Z"),
    rounds:[round({ challenge_date:"2026-08-24", closes_at:"2026-08-26T14:00:00.000Z" })],
    circleTimeZone:SYDNEY,
    playerTimeZone:SYDNEY,
    personalGames:PERSONAL_GAMES,
  });
  const merged = plan.notifications.filter((item) => item.date === "2026-08-24");
  assert.equal(merged.length, 1, "never two notifications at the same moment");
  assert.equal(merged[0].source, "circle");
  assert.equal(merged[0].id, reminderIdForDate("2026-08-24"));
  assert.equal(merged[0].body, "Weekly Hive is ready to play. Hive and 5 more are waiting today.");
  assert.equal(merged[0].includesPersonal, true);
  assert.equal(plan.notifications.length, 31);
  assert.equal(new Set(plan.notifications.map((item) => item.at.getTime())).size, plan.notifications.length);
});

test("a Circle in another timezone keeps its own moment instead of sharing the personal slot", () => {
  const plan = planDailyReminders({
    period:"morning",
    now:new Date("2026-08-22T20:00:00.000Z"),
    rounds:[round({ challenge_date:"2026-08-24", time_zone:SYDNEY, closes_at:"2026-08-26T14:00:00.000Z" })],
    circleTimeZone:SYDNEY,
    playerTimeZone:LONDON,
    personalGames:PERSONAL_GAMES,
  });
  const onTheDate = plan.notifications.filter((item) => item.date === "2026-08-24");
  assert.equal(onTheDate.length, 2, "different moments are genuinely different notifications");
  const circle = onTheDate.find((item) => item.source === "circle");
  const personal = onTheDate.find((item) => item.source === "personal");
  assert.equal(circle.at.toISOString(), "2026-08-23T23:00:00.000Z");
  assert.equal(personal.at.toISOString(), "2026-08-24T08:00:00.000Z");
  assert.notEqual(circle.id, personal.id);
});
