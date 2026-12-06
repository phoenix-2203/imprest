/**
 * One at a time per key, in arrival order. A group's payouts all leave from one wallet through
 * Altana's relay, so when many members ask at once they're lined up instead of colliding; each one
 * still gets its own fresh Textile quote when its turn comes. A failure never blocks the line.
 */
const lines = new Map<string, Promise<unknown>>();

export function inLine<T>(key: string, job: () => Promise<T>): Promise<T> {
  const before = lines.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(job);
  const tail = mine.catch(() => {});
  lines.set(key, tail);
  void tail.then(() => {
    if (lines.get(key) === tail) lines.delete(key);
  });
  return mine;
}

/** How many jobs are waiting or running for this key (for tests and logs). */
export const lineLength = (key: string) => (lines.has(key) ? 1 : 0);
