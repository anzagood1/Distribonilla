/** Where to go after signing in: the page that asked for it, only inside this website. */
export function returnPath(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  const { origin } = window.location;
  if (typeof from !== 'string' || !from.startsWith('/') || !URL.canParse(from, origin)) return '/home';
  const target = new URL(from, origin);
  return target.origin === origin && target.pathname !== '/login' ? from : '/home';
}
