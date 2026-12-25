import { describe, expect, it } from 'vitest';
import { markdownToPlainText } from '../src/utils/rich-text.js';

describe('markdownToPlainText', () => {
  it('preserva colchetes de texto antes de um link', () => {
    expect(markdownToPlainText('[urgente] falar com [Ana](https://example.com)')).toBe('[urgente] falar com Ana');
  });

  it('remove dois links na mesma linha', () => {
    expect(markdownToPlainText('[um](u) e [dois](v)')).toBe('um e dois');
  });

  it('mantém caixas de seleção em texto e remove o link seguinte', () => {
    expect(markdownToPlainText('[x] feito [a](u)')).toBe('[x] feito a');
  });

  it('aceita colchetes equilibrados dentro do rótulo', () => {
    expect(markdownToPlainText('[a [b] c](u)')).toBe('a [b] c');
  });

  it('aceita parênteses equilibrados no destino', () => {
    expect(markdownToPlainText('[clique](https://example.test/a_(b).png)')).toBe('clique');
  });

  it('mantém links sem destino fechado e delimitadores soltos', () => {
    expect(markdownToPlainText('[sem fim](abc')).toBe('[sem fim](abc');
    expect(markdownToPlainText('](')).toBe('](');
  });

  it('remove a sintaxe da imagem e preserva o texto alternativo', () => {
    expect(markdownToPlainText('![alt](u)')).toBe('alt');
  });

  it('mantém colchetes sem link intactos', () => {
    expect(markdownToPlainText('[urgente] e [pendente]')).toBe('[urgente] e [pendente]');
  });

  it('continua removendo links dentro de código inline', () => {
    expect(markdownToPlainText('`[link](u)`')).toBe('link');
  });

  it('processa vinte mil colchetes em menos de um segundo', () => {
    const input = '['.repeat(20_000);
    const start = performance.now();
    expect(markdownToPlainText(input)).toBe(input);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
