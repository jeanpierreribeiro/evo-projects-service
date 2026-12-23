-- Remove respostas antigas de emissão de compartilhamento que persistiram PIN em claro.
-- A repetição dessas emissões agora deve ser atendida sem reapresentar credenciais.
DELETE FROM "idempotency_records"
WHERE "scopeKey" LIKE '%:create_share:%'
  AND "responseJson" ? 'pin';
