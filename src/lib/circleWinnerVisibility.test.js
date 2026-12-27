import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { circleResultSummary, circleResultText, latestClosedOccurrences, latestClosedResult, winnerScoreFromStandings } from "./circleResults.js";
import { CIRCLE_OCCURRENCE_STATE, circleHistoryResultLabel, circleOccurrenceState } from "./circleOccurrenceState.js";

const home=readFileSync(new URL("../Home.jsx",import.meta.url),"utf8");
const circles=readFileSync(new URL("../Circles.jsx",import.meta.url),"utf8");
const standings=readFileSync(new URL("../ChallengeStandings.jsx",import.meta.url),"utf8");
const summaryComponent=readFileSync(new URL("../components/CircleResultSummary.jsx",import.meta.url),"utf8");
const schema=readFileSync(new URL("../../supabase/schemas/public.sql",import.meta.url),"utf8");
const migration=readFileSync(new URL("../../supabase/migrations/202608301200_circle_challenge_lifecycle_notifications.sql",import.meta.url),"utf8");

const closedWeek = {
  challenge_id:44,
  circle_id:7,
  circle_name:"Friday Club",
  challenge_title:"Weekly Hive",
  week_start:"2026-08-17",
  closed_at:"2026-08-24T14:00:05.000Z",
  winner_id:"11111111-1111-4111-8111-111111111111",
  winner_name:"Maya",
};
const standingsRows = [
  { member_id:closedWeek.winner_id, member_name:"Maya", standing_rank:1, challenge_score:480, rounds_played:7, rounds_total:7, is_private:false },
  { member_id:"22222222-2222-4222-8222-222222222222", member_name:"Sam", standing_rank:2, challenge_score:410, rounds_played:7, rounds_total:7, is_private:false },
];

test("the winner and their final score come from the server's own award and standings", () => {
  const summary = circleResultSummary(closedWeek, standingsRows);
  assert.deepEqual(summary, {
    challengeId:44,
    circleId:7,
    circleName:"Friday Club",
    challengeTitle:"Weekly Hive",
    weekStart:"2026-08-17",
    closedAt:"2026-08-24T14:00:05.000Z",
    winnerId:closedWeek.winner_id,
    winnerName:"Maya",
    score:480,
  });
  assert.equal(circleResultText(summary, closedWeek.winner_id), "You won · 480 pts");
  assert.equal(circleResultText(summary, "someone-else"), "Maya won · 480 pts");
});

test("an occurrence that is not closed, or has no award, never reports a winner", () => {
  assert.equal(circleResultSummary({ ...closedWeek, closed_at:null }, standingsRows), null);
  assert.equal(circleResultSummary({ ...closedWeek, winner_id:null }, standingsRows), null);
  assert.equal(latestClosedResult([
    { ...closedWeek, closed_at:null },
    { ...closedWeek, challenge_id:45, winner_id:null },
  ]), null);
});

test("the most recent closed week wins, and a winner's absence from the standings only drops the score", () => {
  const older = { ...closedWeek, challenge_id:40, closed_at:"2026-08-17T14:00:00.000Z", winner_id:"33333333-3333-4333-8333-333333333333", winner_name:"Ada" };
  assert.equal(latestClosedResult([older, closedWeek]).challenge_id, 44);
  assert.equal(latestClosedResult([older, { ...closedWeek, closed_at:null }]).challenge_id, 40);
  const hiddenWinner = circleResultSummary(closedWeek, [{ member_id:"someone-else", member_name:"Sam", standing_rank:1, challenge_score:410 }]);
  assert.equal(hiddenWinner.winnerName, "Maya");
  assert.equal(hiddenWinner.score, null, "a missing standings row must not invent a score");
  assert.equal(circleResultText(hiddenWinner, "someone-else"), "Maya won");
  assert.equal(winnerScoreFromStandings(standingsRows, closedWeek.winner_id), 480);
  assert.equal(winnerScoreFromStandings(standingsRows, null), null);
});

test("each Circle reports its own latest closed occurrence", () => {
  const other = { ...closedWeek, challenge_id:46, circle_id:9, closed_at:"2026-08-23T14:00:00.000Z", winner_name:"Sam" };
  const byCircle = latestClosedOccurrences([closedWeek, other, { ...closedWeek, challenge_id:41, circle_id:7, closed_at:"2026-08-10T14:00:00.000Z" }]);
  assert.deepEqual(byCircle.map((item) => item.challenge_id).sort(), [44, 46]);
});

test("a week still in its grace period shows a provisional leader, not a winner", () => {
  const graceRounds = [
    { challenge_date:"2026-08-22", round_state:"final", closes_at:"2026-08-24T14:00:00.000Z" },
    { challenge_date:"2026-08-23", round_state:"grace", closes_at:"2026-08-25T14:00:00.000Z" },
  ];
  assert.equal(circleOccurrenceState(graceRounds), CIRCLE_OCCURRENCE_STATE.GRACE);
  assert.equal(circleHistoryResultLabel({ item:closedWeek, userId:"someone-else", state:CIRCLE_OCCURRENCE_STATE.GRACE }), "Grace period · provisional");
  // The backend gates closing on the same line: the last round must be past
  // its cutoff, or everybody eligible must already be finished.
  assert.match(schema,/public\.circle_challenge_round_state\(challenge\.id,rounds\.last_round\)='final'/);
  assert.match(migration,/or public\.circle_challenge_all_eligible_players_complete\(challenge\.id\)/);
});

test("history only reports a winner for a closed occurrence, read from the award row", () => {
  const history = schema.slice(schema.indexOf("CREATE FUNCTION public.get_my_circle_challenge_history"));
  assert.match(history,/from public\.circle_challenge_reward_awards item/);
  assert.match(history,/left join public\.profiles winner on winner\.id=award\.player_id/);
  assert.match(history,/and challenge\.closed_at is not null/);
});

test("Home surfaces the finished week immediately, with its score, and opens the final standings", () => {
  assert.match(home,/latestCircleResult/);
  assert.match(home,/import CircleResultSummary from "\.\/components\/CircleResultSummary\.jsx"/);
  assert.match(home,/<CircleResultSummary\s+summary=\{latestCircleResult\}/);
  assert.match(home,/weekLabel=\{challengeWeekLabel\(latestCircleResult\.weekStart\)\}/);
  assert.match(home,/get_circle_challenge_standings", \{ target_challenge_id:latestClosed\.challenge_id \}/);
  assert.match(home,/circleResultSummary\(latestClosed, latestStandings \|\| \[\]\)/);
  assert.match(home,/setHistoryExpanded\(true\);\s+chooseHistoricalChallenge\(item\);/);
  assert.match(home,/<details open=\{historyExpanded\} onToggle=/);
  // Past challenges keep the winner and score inline as well.
  assert.match(home,/circleHistoryResultLabel\(\{ item,userId,state:itemState/);
  assert.match(home,/itemWinnerScore/);
  // The final leaderboard highlight is wired for historical periods too.
  assert.match(home,/closed=\{!!selectedPeriod\?\.closed \|\| !!challengeLifecycle\[String\(challengeScope\.id\)\]\?\.closed_at\}/);
  assert.match(home,/winnerId=\{selectedPeriod\?\.winnerId \|\| challengeLifecycle\[String\(challengeScope\.id\)\]\?\.winner_id \|\| null\}/);
});

test("Circles surfaces the last result on the card and in the circle's challenge panel", () => {
  assert.match(circles,/get_my_circle_challenge_history/);
  assert.match(circles,/latestClosedOccurrences\(historyResult\.data \|\| \[\]\)\.filter\(\(item\) => item\.winner_id\)/);
  assert.match(circles,/get_circle_challenge_standings", \{ target_challenge_id:item\.challenge_id \}/);
  assert.match(circles,/<CircleResultSummary compact summary=\{circleResults\[String\(circle\.id\)\]\}/);
  assert.match(circles,/<CircleResultSummary summary=\{circleResults\[String\(rosterCircle\.id\)\]\}/);
});

test("the winner UI reuses the standings' own winner treatment and needs no push", () => {
  assert.match(standings,/const isWinner = closed && winnerId === player\.userId/);
  assert.match(standings,/\{isLeader && \(closed \? "Winner · " : "Current leader · "\)/);
  assert.match(summaryComponent,/circleResultText\(summary, userId\)/);
  assert.match(summaryComponent,/Trophy/);
  for (const [name, source] of [["Home",home],["Circles",circles]]) {
    assert.doesNotMatch(source, /notification_preferences/, `${name} must not gate the result on notification settings`);
  }
});

