import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migrationAntiga = readFileSync(
  new URL('../prisma/migrations/20261027213000_custom_fields_time_entries_indicators/migration.sql', import.meta.url),
  'utf8'
);
const migracaoNova = readFileSync(
  new URL('../prisma/migrations/20261228120000_alinha_schema/migration.sql', import.meta.url),
  'utf8'
);

describe('migrações de alinhamento do schema', () => {
  it('tolera updatedAt já criado em custom_fields pela migração antiga', () => {
    expect(migrationAntiga).toMatch(/ADD COLUMN IF NOT EXISTS\s+"updatedAt"/);
  });

  it('alinha colunas e defaults de forma repetível', () => {
    expect(migracaoNova).toMatch(/DROP COLUMN IF EXISTS "position"/);
    expect(migracaoNova).toMatch(/ALTER COLUMN "type" SET DEFAULT 'text'/);
    expect(migracaoNova).toMatch(/ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP/);
    expect(migracaoNova).toMatch(/ALTER COLUMN "type" SET DEFAULT 'task'/);
    expect(migracaoNova).toMatch(/UPDATE "notifications" SET "content" = '' WHERE "content" IS NULL/);
    expect(migracaoNova).toMatch(/ALTER COLUMN "content" SET NOT NULL/);
    expect(migracaoNova).toMatch(/DROP COLUMN IF EXISTS "updatedAt"/);
    expect(migracaoNova).toMatch(/ALTER COLUMN "durationMinutes" SET DEFAULT 0/);
  });
});
