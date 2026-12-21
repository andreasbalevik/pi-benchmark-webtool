export type Pair = {
  metric: 'passes' | 'usable' | 'time' | 'tokens' | 'spread' | null;
  advantage: number;
  timeDelta: number;
  tokenDelta: number | null;
  timePct: number | null;
  tokensPct: number | null;
  faster: number;
  tasks: number;
};

function amount(value: number) {
  return (Math.round(Math.abs(value) * 10) / 10 || '<0.1').toString();
}

export function winningMargin(pair: Pair, runnerUp: string) {
  const n = amount(pair.advantage);
  switch (pair.metric) {
    case 'passes': return n + ' percentage points more example passes than ' + runnerUp + '.';
    case 'usable': return n + ' percentage points more usable results than ' + runnerUp + '.';
    case 'spread': return n + ' ms less within-task variation than ' + runnerUp + '.';
    case 'time': return n + '% less time per task than ' + runnerUp + '.';
    case 'tokens': return n + '% fewer tokens per task than ' + runnerUp + '.';
    default: return 'No clear winner.';
  }
}

export function referenceSummary(pair: Pair) {
  function delta(value: number | null, unit: string) {
    if (value == null) return unit + ' unavailable';
    return (value === 0 ? '0' : (value > 0 ? '+' : '−') + amount(value)) + '% ' + unit;
  }
  return [delta(pair.timePct, 'time'), delta(pair.tokensPct, 'tokens'),
    'faster on ' + pair.faster + '/' + pair.tasks + ' tasks'].join(' · ');
}
