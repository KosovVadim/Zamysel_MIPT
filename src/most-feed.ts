// One subscription per database connection pool. Notifications carry no user data.
export function feed(connect: (notify: (project: string) => void, lost: () => void) => Promise<void>) {
  const groups = new Map<string, Set<(lost?: boolean) => void>>();
  let ready: Promise<void> | undefined;
  const notify = (id: string) => groups.get(id)?.forEach(wake => wake());
  function lost() {
    ready = undefined;
    // Reconnect clients with their last cursor, including writes during an outage.
    for (const group of groups.values()) for (const wake of group) wake(true);
  }
  return async (id: string, wake: (lost?: boolean) => void) => {
    ready ??= connect(notify, lost).catch(error => { ready = undefined; throw error; });
    await ready;
    const group = groups.get(id) ?? new Set();
    groups.set(id, group);
    group.add(wake);
    return () => {
      group.delete(wake);
      if (!group.size) groups.delete(id);
    };
  };
}
