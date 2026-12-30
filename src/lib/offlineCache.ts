/**
 * Clears all client-side / offline cached user data on logout or account deletion,
 * preserving only the non-sensitive light/dark UI theme preference.
 */
export async function clearOfflineCachedData(): Promise<void> {
  if (typeof window === 'undefined') return;

  try {
    const theme = window.localStorage.getItem('ledger-theme');
    window.localStorage.clear();
    if (theme === 'light' || theme === 'dark') {
      window.localStorage.setItem('ledger-theme', theme);
    }
  } catch {
    // Ignore storage access restrictions
  }

  try {
    window.sessionStorage.clear();
  } catch {
    // Ignore storage access restrictions
  }

  // Clear Cache Storage API caches (service worker / offline caches)
  try {
    if ('caches' in window && typeof window.caches.keys === 'function') {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }
  } catch {
    // Ignore Cache API errors
  }

  // Clear IndexedDB databases if browser exposes databases()
  try {
    if (
      'indexedDB' in window &&
      typeof (window.indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> })
        .databases === 'function'
    ) {
      const dbs = await (
        window.indexedDB as IDBFactory & { databases: () => Promise<Array<{ name?: string }>> }
      ).databases();
      await Promise.all(
        dbs
          .filter((d) => Boolean(d.name))
          .map(
            (d) =>
              new Promise<void>((resolve) => {
                const req = window.indexedDB.deleteDatabase(d.name!);
                req.onsuccess = () => resolve();
                req.onerror = () => resolve();
                req.onblocked = () => resolve();
              })
          )
      );
    }
  } catch {
    // Ignore IndexedDB errors
  }
}
