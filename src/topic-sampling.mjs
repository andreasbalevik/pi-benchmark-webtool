export const difficulties = ['Easy', 'Medium', 'Hard'];

// Each problem may fill only one slot, even when it has several topics.
// Reassign an earlier choice along an alternating path if that frees a slot.
function assign(bucket, owners, seen) {
  if (seen.has(bucket)) return false;
  seen.add(bucket);
  const free = bucket.ids.find(id => !owners.has(id));
  if (free !== undefined) {
    owners.set(free, bucket);
    return true;
  }
  for (const id of bucket.ids) {
    if (assign(owners.get(id), owners, seen)) {
      owners.set(id, bucket);
      return true;
    }
  }
  return false;
}

export function sampleTopics(shuffled, topics, levels, count) {
  const buckets = topics.flatMap(topic => levels.map(difficulty => ({
    topic, difficulty, ids: shuffled.filter(p => p.difficulty === difficulty && p.topics.includes(topic)).map(p => p.problemId),
    problemIds: [],
  })));
  const owners = new Map();
  // Fill one slot per topic and level before trying for a second.
  let active = [...buckets].sort((a, b) => a.ids.length - b.ids.length);
  for (let round = 0; round < count && active.length; round++) {
    active = active.filter(bucket => round < bucket.ids.length && assign(bucket, owners, new Set()));
  }
  for (const [id, bucket] of owners) bucket.problemIds.push(id);
  const requested = count * buckets.length;
  const problemIds = [...owners.keys()];
  return {
    problemIds, requested, matched: owners.size, satisfied: requested === owners.size,
    coverage: buckets.map(({ topic, difficulty, problemIds }) => ({ topic, difficulty, problemIds })),
  };
}
