type Result = { score?: number; duration: { median: number | null } };

// Rank sums measure placement, not speed. Only use time when it decided the tie.
export function winningMargin(first: Result, second: Result, runnerUp: string) {
  const byTime = first.score == null || second.score == null || first.score === second.score;
  const best = byTime ? first.duration.median : first.score;
  const baseline = byTime ? second.duration.median : second.score;
  if (best == null || baseline == null || baseline <= 0 || best >= baseline) {
    return runnerUp + ' placed second.';
  }
  const rounded = Math.round((baseline - best) / baseline * 1000) / 10;
  const percent = rounded === 0 ? '<0.1' : rounded;
  return percent + '% lower ' + (byTime ? 'median time' : 'rank sum') + ' than ' + runnerUp + '.';
}
