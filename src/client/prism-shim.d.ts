declare module 'prismjs/components/prism-core' {
  export interface Token {
    type: string;
    content: string | Array<string | Token>;
    alias?: string | string[];
    length: number;
  }
  export type Grammar = Record<string, unknown>;
  const Prism: {
    languages: Record<string, Grammar | undefined>;
    tokenize: (text: string, grammar: Grammar) => Array<string | Token>;
  };
  export default Prism;
}
declare module 'prismjs/components/prism-abap.min.js';
declare module 'prismjs/components/prism-sql.min.js';
declare module 'prismjs/components/prism-javascript.min.js';
declare module 'prismjs/components/prism-typescript.min.js';
declare module 'prismjs/components/prism-json.min.js';
declare module 'prismjs/components/prism-python.min.js';
declare module 'prismjs/components/prism-bash.min.js';
declare module 'prismjs/components/prism-css.min.js';
declare module 'prismjs/components/prism-markup.min.js';
