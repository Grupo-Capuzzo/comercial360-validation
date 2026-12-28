export function offlineMode(mark) {
  return mark?.mode === "teste" ? "teste" : "real";
}

export function sameQueueScope(left, right) {
  if (left.userId !== right.userId || left.companyId !== right.companyId) return false;
  const leftMode = offlineMode(left);
  if (leftMode !== offlineMode(right)) return false;
  return leftMode !== "teste" || left.testSessionId === right.testSessionId;
}

export function sameDailySlot(existing, candidate, dayForTimestamp) {
  return existing.commandId !== candidate.commandId
    && sameQueueScope(existing, candidate)
    && existing.kind === candidate.kind
    && dayForTimestamp(existing.occurredAt) === dayForTimestamp(candidate.occurredAt);
}
