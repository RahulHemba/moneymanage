export const LIMITS = {
  messageChars: 2000,
  batchMessages: 500,
  fileBytes: 20 * 1024 * 1024,
  fileLines: 60_000,
  parseTimeoutMs: 200,
  workerStartMs: 5000,
  chunk: 500,
  patternChars: 600,
  freeUnlockAttempts: 3,
  maxCooldownMs: 15 * 60_000,
  restoreCooldownMs: 30_000,
  backupCooldownMs: 10_000
} as const;

export const cooldownMs = (failures: number) =>
  failures < LIMITS.freeUnlockAttempts
    ? 0
    : Math.min(LIMITS.maxCooldownMs, 1000 * 2 ** (failures - LIMITS.freeUnlockAttempts + 1));
