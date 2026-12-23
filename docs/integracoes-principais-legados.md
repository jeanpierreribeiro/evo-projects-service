# Recuperação de principais de integração legados

A migração `20261223100000_integration_grant_security` não atribui proprietário aos principais antigos. Eles continuam no banco com `ownerWorkspaceId` nulo, mas suas credenciais deixam de autenticar e a administração de credenciais e grants é bloqueada. Não deduza o workspace proprietário a partir dos grants existentes.

## Inventário

Execute no ambiente do serviço com acesso ao banco:

```sh
npx tsx scripts/integrations/inventario-principais-sem-dono.ts
```

O comando é somente leitura. Para cada principal sem proprietário, lista o ID, nome e estado, credenciais não revogadas e ainda válidas (ID, prefixo público e expiração) e grants não revogados e ainda válidos (ID, workspace, projeto, ferramentas, modo, `canShare` e expiração). Não exibe chave secreta nem hash. Credenciais expiradas/revogadas e grants expirados/revogados não são listados como ativos.

## Procedimento de recuperação

1. Um ADMIN identifica com os responsáveis de negócio o workspace correto e os consumidores do principal legado.
2. Um ADMIN desse workspace cria um principal novo, que já fica vinculado ao workspace correto.
3. O ADMIN emite uma credencial nova e concede os grants necessários em cada workspace/projeto de destino. O ADMIN do workspace de destino deve aprovar cada grant; conceda somente as ferramentas e o modo necessários.
4. Troque a chave no consumidor e confirme que o fluxo usa a credencial nova. Os consumidores conhecidos de credenciais `sp_*` são `evo-processes-service` (Processos) e `evo-helpers-service` (Ajudantes). Verifique também os demais consumidores que aparecerem no inventário operacional antes de encerrar a troca.
5. Depois de confirmar a operação com a chave nova e antes da limpeza, registre o operador, horário UTC, ID do principal e ticket de mudança no sistema de auditoria operacional.

As credenciais do principal sem dono já não autenticam. A API também não permite revogar suas credenciais nem desativar o principal, pois a gestão exige um ADMIN proprietário. A limpeza é opcional e deve ser feita diretamente no banco por um operador autorizado, depois da troca e da conferência do inventário. Antes de executar, abra um registro no sistema de auditoria operacional contendo operador, horário UTC, ID do principal e ticket; anexe também a saída `NOTICE` do SQL. Substitua os três valores marcados e execute o bloco em uma única sessão/transação:

```sql
BEGIN;

DO $cleanup$
DECLARE
  target_id text := '<ID_DO_PRINCIPAL>';
  operator_name text := '<OPERADOR>';
  change_ticket text := '<TICKET>';
  principal_row "service_principals"%ROWTYPE;
BEGIN
  IF target_id = '' OR operator_name = '' OR change_ticket = '' THEN
    RAISE EXCEPTION 'ID, operador e ticket são obrigatórios';
  END IF;

  -- Trava e valida antes da primeira alteração. Se já tiver dono, nada muda.
  SELECT * INTO principal_row
  FROM "service_principals"
  WHERE "id" = target_id
  FOR UPDATE;
  IF NOT FOUND OR principal_row."ownerWorkspaceId" IS NOT NULL THEN
    RAISE EXCEPTION 'Principal ausente ou deixou de ser órfão: %', target_id;
  END IF;

  UPDATE "service_credentials" c
  SET "revokedAt" = COALESCE(c."revokedAt", CURRENT_TIMESTAMP)
  WHERE c."principalId" = target_id
    AND EXISTS (SELECT 1 FROM "service_principals" p WHERE p."id" = target_id AND p."ownerWorkspaceId" IS NULL);
  UPDATE "integration_grants" g
  SET "revokedAt" = COALESCE(g."revokedAt", CURRENT_TIMESTAMP), "updatedAt" = CURRENT_TIMESTAMP
  WHERE g."principalId" = target_id
    AND EXISTS (SELECT 1 FROM "service_principals" p WHERE p."id" = target_id AND p."ownerWorkspaceId" IS NULL);
  UPDATE "service_principals" p
  SET "isActive" = FALSE, "updatedAt" = CURRENT_TIMESTAMP
  WHERE p."id" = target_id AND p."ownerWorkspaceId" IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'O principal mudou durante a limpeza: %', target_id;
  END IF;

  -- Conferência ainda dentro da transação; qualquer divergência reverte tudo.
  IF EXISTS (SELECT 1 FROM "service_principals" p WHERE p."id" = target_id AND
      (p."ownerWorkspaceId" IS NOT NULL OR p."isActive")) OR
     EXISTS (SELECT 1 FROM "service_credentials" c WHERE c."principalId" = target_id AND c."revokedAt" IS NULL) OR
     EXISTS (SELECT 1 FROM "integration_grants" g WHERE g."principalId" = target_id AND g."revokedAt" IS NULL) THEN
    RAISE EXCEPTION 'Conferência da limpeza divergiu para o principal: %', target_id;
  END IF;
  RAISE NOTICE 'integration principal cleanup; principal=%; operator=%; ticket=%; utc=%',
    target_id, operator_name, change_ticket, CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
END
$cleanup$;

COMMIT;
```

O bloco aborta e reverte a transação se o principal não existir, tiver dono ou a conferência divergir. Guarde a saída `NOTICE` junto ao registro de auditoria e confirme o resultado antes de encerrar. Não apague o principal nem atribua um dono durante essa limpeza.

Não reutilize nem copie o segredo antigo. O inventário mostra somente o prefixo público para localizar credenciais; a credencial nova deve ser armazenada no mecanismo de segredos do consumidor.
