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
5. Depois de confirmar a operação com a chave nova, revogue as credenciais do principal antigo e desative o principal antigo conforme o processo operacional.

Não reutilize nem copie o segredo antigo. O inventário mostra somente o prefixo público para localizar credenciais; a credencial nova deve ser armazenada no mecanismo de segredos do consumidor.
