import { describe, expect, it } from 'vitest';
import { markdownToPlainText } from '../src/utils/rich-text.js';

describe('regressões PJ39-S1d sem banco', () => {
  it('extrai o rótulo completo de links com parênteses equilibrados e decodifica entidades HTML', () => {
    expect(markdownToPlainText('[clique](javascript:alert(1)) &copy; &euro;')).toBe('clique © €');
    expect(markdownToPlainText('![gráfico](https://example.test/a_(b).png)')).toBe('gráfico');
  });
});
