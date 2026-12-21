// Pi includes reasoning in output and reports cache traffic separately.
const valid = value => Number.isFinite(value) && value >= 0;

export function totalTokens(usage) {
  if (valid(usage?.totalTokens)) return usage.totalTokens;
  const parts = [usage?.input, usage?.output, usage?.cacheRead ?? 0, usage?.cacheWrite ?? 0];
  return parts.every(valid) ? parts.reduce((a, b) => a + b, 0) : null;
}

function sumFields(rows, fields) {
  const totals = {};
  for (const field of fields) {
    if (rows.every(row => valid(row?.[field]))) totals[field] = rows.reduce((n, row) => n + row[field], 0);
  }
  return totals;
}

export function sumUsage(rows, turns = rows.length) {
  const tokens = rows.map(row => totalTokens(row?.usage));
  const observedTokens = tokens.reduce((n, value) => n + (value ?? 0), 0);
  const complete = rows.length > 0 && rows.length >= turns && tokens.every(valid);
  const stats = { usageMessages: rows.length, usageComplete: complete, observedTokens };
  if (!complete) return { usage: null, cost: null, stats };
  const fields = ['input', 'output', 'cacheRead', 'cacheWrite'];
  const usage = sumFields(rows.map(row => row.usage), [...fields, 'reasoning']);
  usage.totalTokens = observedTokens;
  const costs = rows.map(row => row.cost ?? row.usage.cost);
  const cost = costs.every(c => valid(c?.total)) ? sumFields(costs, [...fields, 'total']) : null;
  if (cost) {
    cost.totalFromProvider = costs.every(c => c.totalFromProvider === true);
    usage.cost = cost;
  }
  return { usage, cost, stats };
}

// message_update, turn_end and agent_end can repeat the same usage.
export function usageCollector() {
  const messages = [];
  let turns = 0;
  return {
    observe(record) {
      if (record?.type === 'turn_start') turns++;
      if (record?.type === 'message_end' && record.message?.role === 'assistant') messages.push(record.message);
    },
    summary(expectedTurns = 0) { return sumUsage(messages, Math.max(turns, expectedTurns)); },
  };
}
