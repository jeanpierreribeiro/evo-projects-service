-- projects-test-db.sql
-- Semeia dados de teste para a suíte de integração do evo-projects-service.
--
-- USO:
--   pnpm exec prisma db execute --file test/seed/projects-test-db.sql --schema prisma/schema.prisma

BEGIN;

SET search_path TO projects;

-- 1. Workspaces (principal + secundário para testes de isolamento/resolução CRM)
INSERT INTO "workspaces" ("id", "name", "slug", "timezone", "isArchived", "createdAt", "updatedAt")
VALUES
  ('seed-ws-operacao-principal', 'Operação Principal', 'operacao-principal', 'America/Sao_Paulo', false, NOW(), NOW()),
  ('seed-ws-operacao-secundaria', 'Operação Secundária', 'operacao-secundaria', 'America/Sao_Paulo', false, NOW(), NOW())
ON CONFLICT DO NOTHING;

-- 2. Membros ativos (ADMIN, MEMBER, VIEWER no principal; ADMIN no secundário)
INSERT INTO "workspace_members" ("id", "workspaceId", "userId", "email", "name", "role", "status", "createdAt", "updatedAt")
VALUES
  ('seed-wm-principal-admin', 'seed-ws-operacao-principal', 'seed-user-admin', 'admin-seed@exemplo.test', 'Admin Seed', 'ADMIN'::"WorkspaceRole", 'ACTIVE', NOW(), NOW()),
  ('seed-wm-principal-member', 'seed-ws-operacao-principal', 'seed-user-member', 'member-seed@exemplo.test', 'Member Seed', 'MEMBER'::"WorkspaceRole", 'ACTIVE', NOW(), NOW()),
  ('seed-wm-principal-viewer', 'seed-ws-operacao-principal', 'seed-user-viewer', 'viewer-seed@exemplo.test', 'Viewer Seed', 'VIEWER'::"WorkspaceRole", 'ACTIVE', NOW(), NOW()),
  ('seed-wm-secundaria-admin', 'seed-ws-operacao-secundaria', 'seed-user-sec-admin', 'admin-sec@exemplo.test', 'Admin Secundário Seed', 'ADMIN'::"WorkspaceRole", 'ACTIVE', NOW(), NOW())
ON CONFLICT DO NOTHING;

-- 3. Projetos ativos
INSERT INTO "projects" ("id", "workspaceId", "name", "slug", "key", "taskCounter", "isArchived", "createdAt", "updatedAt")
VALUES
  ('seed-proj-principal', 'seed-ws-operacao-principal', 'Projeto Principal', 'projeto-principal', 'PRIN', 2, false, NOW(), NOW()),
  ('seed-proj-secundario', 'seed-ws-operacao-secundaria', 'Projeto Secundário', 'projeto-secundario', 'SEC', 1, false, NOW(), NOW())
ON CONFLICT DO NOTHING;

-- 4. Colunas
INSERT INTO "columns" ("id", "projectId", "name", "position", "orderVersion", "isDoneColumn", "createdAt", "updatedAt")
VALUES
  ('seed-col-principal-todo', 'seed-proj-principal', 'A Fazer', 0, 1, false, NOW(), NOW()),
  ('seed-col-principal-done', 'seed-proj-principal', 'Concluído', 1, 1, true, NOW(), NOW()),
  ('seed-col-secundario-todo', 'seed-proj-secundario', 'A Fazer', 0, 1, false, NOW(), NOW())
ON CONFLICT DO NOTHING;

-- 5. Tarefas ativas
INSERT INTO "tasks" (
  "id", "taskNumber", "version", "workspaceId", "projectId", "columnId",
  "title", "priority", "assigneeId", "assigneeName", "position", "tags",
  "isArchived", "approvalStatus", "createdAt", "updatedAt"
)
VALUES
  (
    'seed-task-principal-1', 1, 1, 'seed-ws-operacao-principal', 'seed-proj-principal', 'seed-col-principal-todo',
    'Tarefa inicial de integração 1', 'MEDIUM'::"Priority", 'seed-user-admin', 'Admin Seed', 0, ARRAY['Seed']::TEXT[],
    false, 'NONE'::"ApprovalStatus", NOW(), NOW()
  ),
  (
    'seed-task-principal-2', 2, 1, 'seed-ws-operacao-principal', 'seed-proj-principal', 'seed-col-principal-todo',
    'Tarefa inicial de integração 2', 'LOW'::"Priority", 'seed-user-member', 'Member Seed', 1, ARRAY['Urgente']::TEXT[],
    false, 'NONE'::"ApprovalStatus", NOW(), NOW()
  ),
  (
    'seed-task-secundario-1', 1, 1, 'seed-ws-operacao-secundaria', 'seed-proj-secundario', 'seed-col-secundario-todo',
    'Tarefa secundária de integração', 'NONE'::"Priority", 'seed-user-sec-admin', 'Admin Secundário Seed', 0, ARRAY[]::TEXT[],
    false, 'NONE'::"ApprovalStatus", NOW(), NOW()
  )
ON CONFLICT DO NOTHING;

-- 6. Etiquetas e vínculos
INSERT INTO "labels" ("id", "workspaceId", "name", "normalizedName", "color", "createdAt", "updatedAt")
VALUES
  ('seed-label-seed', 'seed-ws-operacao-principal', 'Seed', 'seed', '#3b82f6', NOW(), NOW()),
  ('seed-label-urgente', 'seed-ws-operacao-principal', 'Urgente', 'urgente', '#ef4444', NOW(), NOW())
ON CONFLICT DO NOTHING;

INSERT INTO "task_labels" ("taskId", "labelId", "createdAt")
VALUES
  ('seed-task-principal-1', 'seed-label-seed', NOW()),
  ('seed-task-principal-2', 'seed-label-urgente', NOW())
ON CONFLICT DO NOTHING;

COMMIT;
