-- Principals legados ficam sem proprietário; um ADMIN deve vinculá-los antes
-- de voltar a emitir credenciais. Não inferir propriedade de grants antigos.
ALTER TABLE "service_principals" ADD COLUMN "ownerWorkspaceId" TEXT;
ALTER TABLE "service_principals" ADD CONSTRAINT "service_principals_ownerWorkspaceId_fkey"
  FOREIGN KEY ("ownerWorkspaceId") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "service_principals_ownerWorkspaceId_idx" ON "service_principals"("ownerWorkspaceId");

UPDATE "integration_grants" SET "mode" = 'customer_agent' WHERE "mode" = 'customer_support';
