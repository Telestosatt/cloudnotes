import { bookmarkTagRegex } from './bookmarks';

/**
 * Plain-text preview of a note body for the note list: the Markdown the editor writes
 * (highlights, underline spans, tables, task lists, callouts, links, bookmarks, ...) with the markup removed.
 */
export function makeSnippet(body: string, max = 140): string {
  const text = body
    .replace(bookmarkTagRegex(), ' ') // bookmarks: invisible markers (their names are indexed separately for search)
    .replace(/<span\b[^>]*>\s*<\/span>/gi, '') // empty marker spans
    .replace(/<\/?(?:span|u|mark|sub|sup)\b[^>]*>/gi, '') // inline HTML that sits inside a line (a coloured highlight: no stray space before a comma)
    .replace(/<\/?(?:br|div|p)\b[^>]*>/gi, ' ') // line and block breaks
    .replace(/!\[((?:\\.|[^\]\\])*)\]\(media\/([^)\s]*)(?:\s+"[^"]*")?\)/g, (_m, cap: string, f: string) => {
      const name = (() => {
        try {
          return decodeURIComponent(f);
        } catch {
          return f;
        }
      })();
      return /\.(weba|ogg|oga|opus|m4a|mp3|wav|aac)$/i.test(name) ? `🎤 ${cap}` : `📎 ${cap || name}`;
    }) // attached files
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images -> alt text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> label
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, ' ') // table separator rows
    .replace(/^[ \t]*(?:>[ \t]*)+(?:\[![A-Za-z]+\][+-]?)?/gm, ' ') // quotes and callout headers
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '') // headings
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '') // list and task markers
    .replace(/>>>/g, ' ')
    .replace(/\\([\\`*_{}[\]()#+\-.!|=~<>])/g, '$1') // backslash escapes
    .replace(/\|/g, ' ') // table cell borders
    .replace(/(\*\*|__|~~|`)/g, '') // bold, highlight, strike, code
    .replace(/(^|[\s(])[*_]+|[*_]+(?=$|[\s).,;:!?])/g, '$1') // italic markers
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, max);
}
