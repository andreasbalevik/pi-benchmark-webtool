export const MIN_REPEATS = 5;
const MIN_EFFECT = 10;
const ALPHA = 0.05;

// Exact two-sided paired sign test. Work in log space for large suites.
function signTest(wins, losses) {
  const n = wins + losses;
  if (wins === losses) return 1;
  let logTerm = -n * Math.LN2;
  let tail = Math.exp(logTerm);
  for (let i = 1; i <= Math.min(wins, losses); i++) {
    logTerm += Math.log((n - i + 1) / i);
    tail += Math.exp(logTerm);
  }
  return Math.min(1, 2 * tail);
}

export function winnerEvidence(index, rows, data, timed, trials) {
  let repeats = Infinity, effect = Infinity, p = 0, points = false, consistent = true;
  for (const [j, other] of rows.entries()) {
    if (j === index) continue;
    const pair = rows[index].matchups[other.snapshotId];
    const key = pair.metric;
    const quality = key === 'passes' || key === 'usable';
    const batches = quality ? trials : timed;
    const byTask = [index,j].map(i => Map.groupBy(batches[i], e => e.taskOrdinal));
    const votes = new Map();
    const coverage = new Map();
    let k = 0;
    for (const [task, left] of byTask[0]) {
      const right = byTask[1].get(task) ?? [];
      const samples = [left,right].map(group => quality
        ? group.filter(e => key === 'usable' || e.assessed)
        : group.filter(e => e.qualityStats?.verification?.status === 'passed'));
      // One complete matched block can replace a sparse historical block.
      // Never add repetitions across environments to reach the threshold.
      const input = JSON.stringify([left[0].inputSha256 ?? task, left[0].modelKey]);
      const matchedCount = Math.min(...samples.map(g => g.length));
      coverage.set(input, Math.max(coverage.get(input) ?? 0, matchedCount));
      let delta;
      if (quality) {
        const rate = g => g.filter(e => e[key === 'passes' ? 'passed' : 'usable']).length / (g.length || 1);
        delta = 100 * (rate(samples[0]) - rate(samples[1]));
      } else {
        const a = data[index].tasks[k][key], b = data[j].tasks[k][key];
        delta = 100 * (b - a) / (Math.max(a,b) || 1);
      }
      k++;
      // Repeated tasks across suites and models still cast only one vote.
      const id = left[0].problemId ?? task;
      votes.set(id, (votes.get(id) ?? 0) + Math.sign(delta));
    }
    for (const count of coverage.values()) repeats = Math.min(repeats, count);
    const signs = [...votes.values()];
    const wins = signs.filter(x => x > 0).length;
    const losses = signs.filter(x => x < 0).length;
    consistent &&= wins > losses;
    const probability = signTest(wins, losses);
    p = Math.max(p, probability);
    const margin = key === 'spread'
      ? 100 * pair.advantage / (Math.max(data[index].evidence.spread, data[j].evidence.spread) || 1)
      : pair.advantage;
    if (margin < effect) { effect = margin; points = quality; }
  }
  if (!Number.isFinite(repeats)) repeats = 0;
  return { repeats, effect, points, p, consistent, minRepeats: MIN_REPEATS, minEffect: MIN_EFFECT, alpha: ALPHA,
    qualifies: consistent && repeats >= MIN_REPEATS && effect >= MIN_EFFECT && p < ALPHA };
}
