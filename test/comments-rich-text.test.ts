import { describe, expect, it } from 'vitest';
import { countVisibleText, hasVisibleText, sanitizeRichText } from '../src/utils/rich-text.js';
import { toCommentDTO } from '../src/dto/task-dto.js';
import { buildPublicCard } from '../src/share/public-card.js';

describe('projeção única e formato seguro de comentários', () => {
  it('sanitiza HTML, limita links e remove conteúdo ativo', () => {
    const clean = sanitizeRichText('<p onclick="x">Olá<script>alert(1)</script> <a href="//evil.test">link</a><a href="https://safe.test">ok</a></p>');
    expect(clean).not.toContain('script');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('//evil.test');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');
    expect(clean).toContain('target="_blank"');
  });
  it('conta texto visível e identifica notas sem conteúdo', () => {
    expect(countVisibleText('<p>A&amp;B</p>')).toBe(3);
    expect(hasVisibleText('<p><br></p>')).toBe(false);
  });
  it('mantém o cliente atual vendo texto puro para HTML', () => {
    const dto = toCommentDTO({ id: 'c', taskId: 't', userId: 'u', userName: 'N', content: '<p>Olá <strong>mundo</strong></p>', bodyFormat: 'HTML', createdAt: new Date(0), updatedAt: new Date(0), mentions: [], attachments: [] });
    expect(dto.content).toBe('Olá mundo');
    expect(dto.contentHtml).toBe('<p>Olá <strong>mundo</strong></p>');
  });
  it('decodifica entidades, separa blocos HTML e reduz Markdown a texto', () => {
    const html = toCommentDTO({ id: 'c', taskId: 't', userId: 'u', userName: 'N', content: '<p>A &amp; B</p><p>C</p>', bodyFormat: 'HTML', createdAt: new Date(0), updatedAt: new Date(0), mentions: [], attachments: [] });
    const md = toCommentDTO({ id: 'm', taskId: 't', userId: 'u', userName: 'N', content: '**A &amp; B** [link](https://example.test)', bodyFormat: 'MARKDOWN', createdAt: new Date(0), updatedAt: new Date(0), mentions: [], attachments: [] });
    expect(html.contentText).toBe('A & B\nC');
    expect(md.content).toBe('**A &amp; B** [link](https://example.test)');
    expect(md.contentText).toBe('A & B link');
  });
  it('não materializa nota, atividade ou anexo interno no cartão público', () => {
    const card = buildPublicCard({
      id: 'task-1', title: 'Tarefa', priority: 'MEDIUM', startDate: null, dueDate: null,
      updatedAt: new Date(0), column: { name: 'Em andamento' }, subtasks: [], resources: [], fieldValues: [],
      description: '![interna](/api/v1/projects/attachments/internal/download)',
      attachments: [
        { id: 'public', filename: 'public.pdf', mimeType: 'application/pdf', sizeBytes: 1 },
        { id: 'internal', filename: 'internal.pdf', mimeType: 'application/pdf', sizeBytes: 1, isInternal: true },
        { id: 'comment', filename: 'comment.pdf', mimeType: 'application/pdf', sizeBytes: 1, commentId: 'c' },
        { id: 'follow', filename: 'follow.pdf', mimeType: 'application/pdf', sizeBytes: 1, followUpId: 'f' },
      ],
    }, { selectedAttachmentIds: ['public', 'internal', 'comment', 'follow'] });
    expect(card.attachments?.map(item => item.id)).toEqual(['public']);
    expect(JSON.stringify(card)).not.toMatch(/followUpId|commentId|isInternal/);
    expect(card.description).toContain('about:blank');
    expect(card.description).not.toContain('/public/shares/undefined/attachments/internal');
  });
});
