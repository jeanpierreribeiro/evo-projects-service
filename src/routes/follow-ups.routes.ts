import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { FollowUpService } from '../services/follow-up.service.js';
import { AppError, ConflictError, ValidationError } from '../errors/app-error.js';
import { IdempotencyService } from '../services/idempotency.service.js';
import { retryTaskProjectChange } from '../services/access.service.js';

const create = z.object({ title: z.string().min(1).max(200), body: z.string().max(50000).optional(), dueAt: z.string(), assigneeId: z.string().optional(), attachmentIds: z.array(z.string()).optional(), completed: z.boolean().optional() }).strict();
const update = z.object({ version: z.number().int().positive(), title: z.string().min(1).max(200).optional(), body: z.string().max(50000).nullable().optional(), dueAt: z.string().optional(), assigneeId: z.string().optional(), attachmentIds: z.array(z.string()).optional() }).strict();
const transition = z.object({ version: z.number().int().positive() }).strict();
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => { const result = schema.safeParse(value); if (!result.success) throw new ValidationError(result.error.issues[0]?.message ?? 'Dados inválidos.'); return result.data; };

export async function followUpsRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', authMiddleware);
  const read = { config: { policy: { action: 'read_task', resource: 'task', minRole: 'VIEWER' as const } } };
  const write = { config: { policy: { action: 'create_follow_up', resource: 'follow_up', minRole: 'MEMBER' as const } } };
  fastify.get('/tasks/:taskId/follow-ups', read, async request => { const p = request.params as { taskId: string }; const q = request.query as any; return FollowUpService.list(p.taskId, request.actor!, q); });
  fastify.post('/tasks/:taskId/follow-ups', write, async (request, reply) => {
    const p = request.params as { taskId: string };
    const input = parse(create, request.body);
    const rawKey = request.headers['idempotency-key'];
    if (Array.isArray(rawKey) || (rawKey !== undefined && (!rawKey.trim() || rawKey.length > 200))) throw new AppError(400, 'IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key deve ter de 1 a 200 caracteres.');
    if (!rawKey) return reply.status(201).send({ data: await FollowUpService.create(p.taskId, input, request.actor!) });
    const task = await FollowUpService.assertTaskAccess(p.taskId, request.actor!, true);
    const scope = IdempotencyService.buildScopeKey(request.actor!.id, task.workspaceId, `create_follow_up:${p.taskId}`, rawKey);
    try {
      const result = await retryTaskProjectChange(() => IdempotencyService.runIdempotent(scope, input, async tx => ({ statusCode: 201, result: { data: await FollowUpService.create(p.taskId, input, request.actor!, tx) } }), { redact: response => ({ data: { id: (response as any).data.id } }) }));
      if (result.fromCache) {
        const old = result.result.data as any;
        return reply.status(result.statusCode).send({ data: await FollowUpService.get(p.taskId, old.id, request.actor!) });
      }
      return reply.status(result.statusCode).send(result.result);
    } catch (error: any) {
      if (error?.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH') throw new ConflictError('Chave de repetição usada com corpo diferente.', 'IDEMPOTENCY_KEY_REUSED');
      throw error;
    }
  });
  fastify.get('/tasks/:taskId/follow-ups/:id', read, async request => { const p = request.params as { taskId: string; id: string }; return { data: await FollowUpService.get(p.taskId, p.id, request.actor!) }; });
  fastify.patch('/tasks/:taskId/follow-ups/:id', write, async request => { const p = request.params as { taskId: string; id: string }; return { data: await FollowUpService.update(p.taskId, p.id, parse(update, request.body), request.actor!) }; });
  fastify.delete('/tasks/:taskId/follow-ups/:id', write, async (request, reply) => { const p = request.params as { taskId: string; id: string }; const q = request.query as any; const version = Number(q.version); if (!Number.isInteger(version) || version < 1) throw new ValidationError('version é obrigatória e deve ser positiva.'); await FollowUpService.delete(p.taskId, p.id, version, request.actor!); return reply.status(204).send(); });
  fastify.post('/tasks/:taskId/follow-ups/:id/complete', write, async request => { const p = request.params as { taskId: string; id: string }; const input = parse(transition, request.body); return { data: await FollowUpService.transition(p.taskId, p.id, input.version, 'complete', request.actor!) }; });
  fastify.post('/tasks/:taskId/follow-ups/:id/reopen', write, async request => { const p = request.params as { taskId: string; id: string }; const input = parse(transition, request.body); return { data: await FollowUpService.transition(p.taskId, p.id, input.version, 'reopen', request.actor!) }; });
  fastify.get('/me/follow-ups', read, async request => FollowUpService.listMine(request.actor!, request.query as any));
}
