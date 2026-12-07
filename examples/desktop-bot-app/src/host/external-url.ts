/** The Host admits only links that the renderer's HTTPS openUrl gate can open. */
export function parseHostExternalUrl(target: string, allowedOrigins: readonly string[]): string | null {
  if (!URL.canParse(target)) return null;
  const url = new URL(target);
  return url.protocol === 'https:' && !url.username && !url.password && allowedOrigins.includes(url.origin)
    ? url.href : null;
}
