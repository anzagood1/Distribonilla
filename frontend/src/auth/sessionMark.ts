const KEY = 'DistriBonilla-signed-in';

/**
 * Remembers in this browser that somebody signed in and has not signed out.
 * Without a session, the mark means that it ended by itself. It says nothing about who it was.
 */
export const sessionMark = {
  exists: () => attempt(() => localStorage.getItem(KEY) !== null),
  set: () => attempt(() => localStorage.setItem(KEY, '1')),
  remove: () => attempt(() => localStorage.removeItem(KEY)),
};

/** Some browsers do not let a page store anything. */
function attempt<T>(action: () => T) {
  try {
    return action();
  } catch {
    return undefined;
  }
}
