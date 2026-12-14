/**
 * Colours for code blocks. The highlighter (Prism) and each language are loaded only when a note really has a code block of a
 * known type, so notes without code never download them. Colours are drawn over the text (decorations): the note is not changed.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Grammar, Token } from 'prismjs/components/prism-core';
import { codeFoldKey } from './code-block';

type PrismApi = (typeof import('prismjs/components/prism-core'))['default'];

const MAX_CHARS = 30000; // longer blocks stay plain: colouring them would slow typing down

/** The name typed in the title row → the language to load. */
const ALIASES: Record<string, string> = {
  abap: 'abap',
  sql: 'sql',
  js: 'javascript',
  javascript: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  json: 'json',
  py: 'python',
  python: 'python',
  sh: 'bash',
  bash: 'bash',
  shell: 'bash',
  css: 'css',
  html: 'markup',
  xml: 'markup',
  svg: 'markup',
};
const LOADERS: Record<string, () => Promise<unknown>> = {
  abap: () => import('prismjs/components/prism-abap.min.js'),
  sql: () => import('prismjs/components/prism-sql.min.js'),
  javascript: () => import('prismjs/components/prism-javascript.min.js'),
  typescript: async () => {
    await import('prismjs/components/prism-javascript.min.js');
    await import('prismjs/components/prism-typescript.min.js');
  },
  json: () => import('prismjs/components/prism-json.min.js'),
  python: () => import('prismjs/components/prism-python.min.js'),
  bash: () => import('prismjs/components/prism-bash.min.js'),
  css: () => import('prismjs/components/prism-css.min.js'),
  markup: () => import('prismjs/components/prism-markup.min.js'),
};

export const languageOf = (typed: unknown): string | null => ALIASES[String(typed ?? '').toLowerCase()] ?? null;

let prism: PrismApi | null = null;
let prismLoading: Promise<PrismApi> | null = null;
const loaded = new Set<string>();
const loading = new Map<string, Promise<void>>();

async function loadPrism(): Promise<PrismApi> {
  if (prism) return prism;
  prismLoading ??= import('prismjs/components/prism-core').then((m) => {
    const p = m.default;
    (globalThis as { Prism?: unknown }).Prism = p; // the language files add themselves to this
    prism = p;
    return p;
  });
  return prismLoading;
}

function loadLanguage(lang: string): Promise<void> {
  const known = loading.get(lang);
  if (known) return known;
  const p = loadPrism()
    .then(() => LOADERS[lang]())
    .then(() => void loaded.add(lang))
    .catch(() => undefined); // offline or blocked: the code simply stays plain
  loading.set(lang, p);
  return p;
}

const classOf = (t: Token): string => `tok-${t.type}${t.alias ? ' tok-' + (Array.isArray(t.alias) ? t.alias.join(' tok-') : t.alias) : ''}`;

function walk(tokens: Array<string | Token>, base: number, out: Decoration[], inherited: string) {
  let at = base;
  for (const t of tokens) {
    if (typeof t === 'string') {
      at += t.length;
      continue;
    }
    const cls = `${inherited} ${classOf(t)}`.trim();
    if (Array.isArray(t.content)) {
      walk(t.content, at, out, cls);
    } else if (t.length > 0) {
      out.push(Decoration.inline(at, at + t.length, { class: `tok ${cls}` }));
    }
    at += t.length;
  }
}

function colour(doc: PMNode, closed: readonly number[]): DecorationSet {
  const api = prism;
  if (!api) return DecorationSet.empty;
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return true;
    const lang = languageOf(node.attrs.language);
    const text = node.textContent;
    if (lang && loaded.has(lang) && text && text.length <= MAX_CHARS && !closed.includes(pos)) {
      const grammar = api.languages[lang] as Grammar | undefined;
      if (grammar) walk(api.tokenize(text, grammar), pos + 1, decos, '');
    }
    return false;
  });
  return DecorationSet.create(doc, decos);
}

const colorKey = new PluginKey<DecorationSet>('codeColors');

export function codeColorsPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: colorKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, prev, _old, state) {
        const closed = codeFoldKey.getState(state)?.closed ?? [];
        const foldMoved = !!tr.getMeta(codeFoldKey);
        if (!tr.docChanged && !tr.getMeta(colorKey) && !foldMoved) return prev;
        return colour(tr.doc, closed);
      },
    },
    props: { decorations: (state) => colorKey.getState(state) },
    view: (view) => {
      let gone = false;
      const need = (doc: PMNode) => {
        const wanted = new Set<string>();
        doc.descendants((node) => {
          if (node.type.name !== 'codeBlock') return true;
          const lang = languageOf(node.attrs.language);
          if (lang && !loaded.has(lang) && node.textContent) wanted.add(lang);
          return false;
        });
        for (const lang of wanted) {
          void loadLanguage(lang).then(() => {
            if (gone || !loaded.has(lang)) return;
            view.dispatch(view.state.tr.setMeta(colorKey, true).setMeta('addToHistory', false));
          });
        }
      };
      need(view.state.doc);
      return {
        update: (v, prevState) => {
          if (v.state.doc !== prevState.doc) need(v.state.doc);
        },
        destroy: () => {
          gone = true;
        },
      };
    },
  });
}
