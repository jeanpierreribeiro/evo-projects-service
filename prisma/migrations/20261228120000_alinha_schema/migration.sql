-- Remove coluna sem uso do modelo.
ALTER TABLE "custom_fields" DROP COLUMN IF EXISTS "position";

-- Alinha defaults definidos no schema Prisma.
ALTER TABLE "custom_fields" ALTER COLUMN "type" SET DEFAULT 'text';
ALTER TABLE "custom_fields" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "notifications" ALTER COLUMN "type" SET DEFAULT 'task';

-- Permite tornar content obrigatório sem perder registros existentes.
UPDATE "notifications" SET "content" = '' WHERE "content" IS NULL;
ALTER TABLE "notifications" ALTER COLUMN "content" SET NOT NULL;

-- time_entries.updatedAt não existe no modelo e não é usado pelo serviço.
ALTER TABLE "time_entries" DROP COLUMN IF EXISTS "updatedAt";
ALTER TABLE "time_entries" ALTER COLUMN "durationMinutes" SET DEFAULT 0;
