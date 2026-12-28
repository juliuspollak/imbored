// Which Circle week just finished, who won it and with what score.
//
// The winner always comes from the server's own award row (the one
// get_my_circle_challenge_history() reads), never from a client-side ranking,
// so an occurrence still in its grace period cannot show a winner and a closed
// one cannot show the wrong one. The score is the winner's final
// challenge_score as public.get_circle_challenge_standings() computed it — the
// same number the award was decided on.

function latestClosedOccurrences(history = []) {
  const byCircle = new Map();
  [...history]
    .filter((item) => item?.closed_at)
    .sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)) || Number(b.challenge_id) - Number(a.challenge_id))
    .forEach((item) => {
      const key = String(item.circle_id);
      if (!byCircle.has(key)) byCircle.set(key, item);
    });
  return [...byCircle.values()];
}

// The most recent closed occurrence that actually has a winner, across all
// Circles: what "last week's result" means on Home.
function latestClosedResult(history = []) {
  return [...(history || [])]
    .filter((item) => item?.closed_at && item?.winner_id)
    .sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)) || Number(b.challenge_id) - Number(a.challenge_id))[0] || null;
}

function winnerScoreFromStandings(standings = [], winnerId = null) {
  if (!winnerId) return null;
  const row = (standings || []).find((item) => String(item?.member_id ?? item?.userId) === String(winnerId));
  const score = Number(row?.challenge_score ?? row?.score);
  return Number.isFinite(score) ? score : null;
}

function circleResultSummary(item, standings = []) {
  if (!item?.closed_at || !item?.winner_id) return null;
  return {
    challengeId:item.challenge_id,
    circleId:item.circle_id,
    circleName:item.circle_name || "",
    challengeTitle:item.challenge_title || item.circle_name || "Weekly challenge",
    weekStart:item.week_start || null,
    closedAt:item.closed_at,
    winnerId:item.winner_id,
    winnerName:item.winner_name || "A circlemate",
    score:winnerScoreFromStandings(standings, item.winner_id),
  };
}

function circleResultText(summary, userId) {
  if (!summary) return "";
  const won = String(summary.winnerId) === String(userId);
  const score = Number.isFinite(summary.score) ? ` · ${summary.score} pts` : "";
  return `${won ? "You won" : `${summary.winnerName} won`}${score}`;
}

export { circleResultSummary, circleResultText, latestClosedOccurrences, latestClosedResult, winnerScoreFromStandings };
