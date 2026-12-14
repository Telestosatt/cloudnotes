/**
 * The security rules of the app's page. Everything else (scripts, styles, pictures, icons) keeps the fixed rules in
 * public/_headers; only the page itself (/) is sent by the Worker, so that the sites allowed for embeds
 * (Settings → Embedded) can be added as frame-src. A test keeps this file and public/_headers the same.
 */
import { frameSources, sanitizeSites } from './embed';

/** The fixed rules, word for word as in public/_headers. */
export const BASE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export const OTHER_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
};

/** The rules for the page: the fixed ones, plus "frame-src <allowed sites>" when any site is allowed. */
export function pageCsp(sites: readonly string[]): string {
  const frames = frameSources(sites);
  return frames ? `${BASE_CSP}; frame-src ${frames}` : BASE_CSP;
}

/** Name of the tag that tells the app which sites the page was loaded with (a list changed later needs a reload). */
export const EMBED_META = 'cn-embed-sites';

/** Adds `<meta name="cn-embed-sites" content="site site …">` to the page, right before </head>. */
export function withEmbedMeta(html: string, sites: readonly string[]): string {
  const clean = sanitizeSites(sites, []);
  const tag = `<meta name="${EMBED_META}" content="${clean.join(' ')}" />`;
  const at = html.indexOf('</head>');
  return at < 0 ? html : `${html.slice(0, at)}    ${tag}\n  ${html.slice(at)}`;
}
