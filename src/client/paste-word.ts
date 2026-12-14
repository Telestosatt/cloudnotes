/**
 * Word (and Outlook) paste a list as plain paragraphs that only carry a "mso-list" style plus a marker ("·", "1.", "a)") in a
 * hidden span. This turns such paragraphs into a real list (nested by Word's level). Anything else is returned untouched:
 * a paste without "mso-list" is never even parsed here.
 */
const MARKER = /^\s*(?:\d+|[a-zA-Z]|[ivxlcdmIVXLCDM]+)[.)]\s*$/;

export function wordListsToHtml(html: string): string {
  if (!/mso-list\s*:/i.test(html)) return html;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const items = Array.from(doc.body.querySelectorAll<HTMLElement>('p')).filter((p) => /mso-list\s*:\s*(?!none)/i.test(p.getAttribute('style') ?? ''));
    if (items.length === 0) return html;
    let list: HTMLElement | null = null; // the outermost list being built; its open nesting is kept in `stack`
    let stack: HTMLElement[] = [];
    for (const p of items) {
      const level = Math.max(1, Number(/level(\d+)/i.exec(p.getAttribute('style') ?? '')?.[1] ?? 1));
      // the marker is the span Word marks "mso-list:Ignore"; its text says bullet or numbered
      let ordered = false;
      p.querySelectorAll<HTMLElement>('span').forEach((s) => {
        if (/mso-list\s*:\s*Ignore/i.test(s.getAttribute('style') ?? '')) {
          ordered = MARKER.test((s.textContent ?? '').replace(/ /g, ' '));
          s.remove();
        }
      });
      const li = doc.createElement('li');
      while (p.firstChild) {
        if (p.firstChild.nodeType === 8) p.firstChild.remove(); // Word's conditional comments
        else li.append(p.firstChild);
      }
      const fresh = !list || p.previousElementSibling !== list || (level === 1 && list.tagName !== (ordered ? 'OL' : 'UL'));
      if (fresh) {
        list = doc.createElement(ordered ? 'ol' : 'ul');
        p.before(list);
        stack = [list];
      }
      while (stack.length > level) stack.pop();
      while (stack.length < level) {
        const parentLi: HTMLElement = stack[stack.length - 1].lastElementChild as HTMLElement ?? stack[stack.length - 1].appendChild(doc.createElement('li'));
        const sub = doc.createElement(ordered ? 'ol' : 'ul');
        parentLi.append(sub);
        stack.push(sub);
      }
      stack[stack.length - 1].append(li);
      p.remove(); // the next list paragraph is the list's next sibling when nothing sits in between
    }
    return doc.body.innerHTML;
  } catch {
    return html;
  }
}
