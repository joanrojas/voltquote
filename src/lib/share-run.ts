/**
 * Runs `run` at most once at a time per key. Callers that arrive while a run is
 * active share the next one, never the active one: it may have read the
 * database before the caller asked.
 */
export function createRunSharer<T>(): (key: string, run: () => Promise<T>) => Promise<T> {
  const lanes = new Map<string, { active: Promise<T>; next: Promise<T> | null }>();

  function start(key: string, run: () => Promise<T>): Promise<T> {
    const active = run();
    const lane = { active, next: null as Promise<T> | null };
    lanes.set(key, lane);
    const clear = () => {
      if (lanes.get(key) === lane && !lane.next) lanes.delete(key);
    };
    active.then(clear, clear);
    return active;
  }

  return (key, run) => {
    const lane = lanes.get(key);
    if (!lane) return start(key, run);
    if (!lane.next) {
      const startNext = () => start(key, run);
      lane.next = lane.active.then(startNext, startNext);
    }
    return lane.next;
  };
}
