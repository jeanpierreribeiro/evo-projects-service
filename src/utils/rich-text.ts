import sanitizeHtml from 'sanitize-html';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const localRequire = createRequire(import.meta.url);
const sanitizeRequire = createRequire(localRequire.resolve('sanitize-html'));
const htmlParserRequire = createRequire(sanitizeRequire.resolve('htmlparser2'));
const entitiesModule = await import(pathToFileURL(htmlParserRequire.resolve('entities')).href) as { decodeHTML: (value: string) => string };
const decodeEntities = entitiesModule.decodeHTML;

const ALLOWED_TAGS = ['p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'code', 'a'];

const options: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: { a: ['href', 'rel', 'target'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowProtocolRelative: false,
  transformTags: {
    a: (_tagName, attribs) => ({
      tagName: 'a',
      attribs: {
        ...(attribs.href && /^(?:https?:\/\/|mailto:)/i.test(attribs.href) ? { href: attribs.href } : {}),
        rel: 'noopener noreferrer nofollow',
        target: '_blank',
      },
    }),
  },
};

export function sanitizeRichText(value: string): string {
  return sanitizeHtml(value, options);
}

export function richTextToPlainText(value: string): string {
  return decodeEntities(sanitizeRichText(value)
    .replace(/<(?:p|li|ul|ol|br)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
}

export function markdownToPlainText(value: string): string {
  return decodeEntities(stripMarkdownLinks(value)
    .replace(/<https?:\/\/[^>]+>/gi, '')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\n{3,}/g, '\n\n').trim());
}

function stripMarkdownLinks(value: string): string {
  const bracketPairs = new Int32Array(value.length).fill(-1);
  const parenthesisPairs = new Int32Array(value.length).fill(-1);
  const bracketStack: number[] = [];
  const parenthesisStack: number[] = [];
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '\\') { index++; continue; }
    if (value[index] === '[') bracketStack.push(index);
    else if (value[index] === ']') {
      const start = bracketStack.pop();
      if (start !== undefined) bracketPairs[start] = index;
    } else if (value[index] === '(') parenthesisStack.push(index);
    else if (value[index] === ')') {
      const start = parenthesisStack.pop();
      if (start !== undefined) parenthesisPairs[start] = index;
    }
  }

  let result = '';
  for (let index = 0; index < value.length;) {
    const image = value.startsWith('![', index);
    const bracketStart = index + (image ? 1 : 0);
    const labelStart = bracketStart + 1;
    if ((!image && value[index] !== '[') || labelStart >= value.length) {
      result += value[index++];
      continue;
    }
    const labelEnd = bracketPairs[bracketStart];
    const destinationStart = labelEnd + 1;
    const destinationEnd = parenthesisPairs[destinationStart];
    if (labelEnd < labelStart || value[destinationStart] !== '(' || destinationEnd < 0) {
      result += value[index++];
      continue;
    }
    result += value.slice(labelStart, labelEnd);
    index = destinationEnd + 1;
  }
  return result;
}

/** Conta o texto que sobra depois de remover marcas e conteúdo ativo. */
function visibleText(value: string): string {
  const text = sanitizeHtml(value, {
    allowedTags: [],
    allowedAttributes: {},
    disallowedTagsMode: 'discard',
  });
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][\da-z]+);/gi, (entity) => {
    const named: Record<string, string> = {
      '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
      '&nbsp;': '\u00a0', '&ensp;': '\u2002', '&emsp;': '\u2003', '&thinsp;': '\u2009',
      '&hairsp;': '\u200a', '&zerowidthspace;': '\u200b', '&zwsp;': '\u200b',
      '&zwnj;': '\u200c', '&zwj;': '\u200d',
    };
    const known = named[entity.toLowerCase()];
    if (known) return known;
    const numeric = entity.match(/^&#(?:x([\da-f]+)|(\d+));$/i);
    if (!numeric) return entity;
    const point = numeric[1] ? Number.parseInt(numeric[1], 16) : Number.parseInt(numeric[2]!, 10);
    return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

export function countVisibleText(value: string): number {
  return [...visibleText(value)].length;
}

/** Texto que contém algo além de espaços visuais e caracteres de largura zero. */
export function hasVisibleText(value: string): boolean {
  return /[^\p{White_Space}\u200b-\u200d\ufeff]/u.test(visibleText(value));
}
