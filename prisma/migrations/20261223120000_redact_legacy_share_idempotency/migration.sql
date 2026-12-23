-- Remova segredos das respostas de emissão já persistidas sem invalidar o replay.
-- O vínculo idempotente, hash do pedido, status e demais campos permanecem intactos.
UPDATE "idempotency_records"
SET "responseJson" = "responseJson" - 'pin' - 'url'
WHERE "scopeKey" LIKE '%:create_share:%'
  AND ("responseJson" ? 'pin' OR "responseJson" ? 'url');
