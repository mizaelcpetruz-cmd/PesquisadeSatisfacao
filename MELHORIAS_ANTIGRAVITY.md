# Petruz Conecta — ajustes a implementar

Este documento é o pedido de trabalho para quem vai ajustar o projeto. Ele descreve o que está errado hoje, o comportamento esperado e como saber que cada item ficou pronto. Leia inteiro antes de editar.

## 1. Contexto

O Petruz Conecta é uma plataforma de disparos de WhatsApp (Zenvia) com dados do SAP Business One (Service Layer) e banco no Supabase. Tem quatro frentes, e todas fazem parte do produto:

1. NPS pós-venda, vinculado a notas fiscais.
2. Reativação de clientes inativos (winback).
3. Aniversários (do contato e da empresa).
4. Campanhas pontuais para uma lista de CardCodes.

O cron é um endpoint HTTP (`POST /api/public/cron/run`) chamado a cada 60 segundos por um agendador. Ele executa, em sequência: limpeza de logs, teste de conexões, reenvio de falhas e processamento das agendas.

Arquivos centrais:

- `src/routes/api/public/cron/run.ts` — endpoint do cron.
- `src/server/services/survey-processor.service.ts` — agendas (NPS e despacho para relacionamento).
- `src/server/services/relationship-processor.service.ts` — reativação, aniversários e campanha pontual.
- `src/server/services/survey-retry.service.ts` — reenvio de registros com falha.
- `src/server/services/connection-check.service.ts` — teste de conexões e alerta por e-mail.
- `src/routes/api/public/zenvia/webhook.ts` — status de entrega, respostas e opt-out.
- `src/routes/api/public/campanha/acesso.ts` — link de campanha (registro de clique).
- `src/integrations/sap/sap-client.server.ts` — consultas ao SAP.
- `scripts/prod-server.mjs` e `scripts/cron-scheduler.mjs` — servidor e agendador de produção.
- `supabase/migrations/` — estrutura do banco.

## 2. Regras de preservação

Estas regras valem para todos os itens.

- Não remova, esconda nem desative nenhuma tela, rota, agenda, categoria de modelo, integração ou configuração existente. O envio de e-mail de contingência do NPS também permanece.
- Não reduza o sistema a NPS. Não crie bloqueios de "piloto".
- Não execute `git reset`, `git restore`, `git checkout --` nem substituições globais. O repositório tem alterações sem commit que precisam ser mantidas.
- Não reestruture a tabela `surveys` em várias tabelas e não crie uma fila/outbox nova. Isso está fora desta rodada (seção 7).
- Mudanças de banco entram como migration nova em `supabase/migrations/`, aditiva e reexecutável (`IF NOT EXISTS`). Não edite migrations já existentes, exceto o item 12.
- Não aplique migrations em banco real e não faça envios reais pela Zenvia. Isso é feito pelo responsável do projeto, em homologação.
- Se uma funcionalidade parecer sem uso, relate a evidência e pare; não apague.
- Antes de editar, liste os arquivos que serão alterados e o motivo de cada um.

## 3. Estado de partida

Na branch `piloto-nps` há cerca de 33 arquivos alterados e 6 novos sem commit. Esse conjunto já foi verificado: `npm run typecheck`, `npm test` (13 testes) e `npm run build` passam, e não há credenciais no diff.

Primeiro passo, antes de qualquer item: confirme com o responsável que esse estado foi salvo em um commit de checkpoint. Se não foi, peça autorização para criá-lo. Não misture as correções abaixo com esse conjunto no mesmo commit.

O que já existe e não precisa ser refeito:

- Índice único que impede duas pesquisas ativas para a mesma nota e ambiente.
- Índice único de relacionamento por agenda, cliente, data e ambiente.
- Reserva atômica (`failed` → `pending`) no reenvio.
- Consentimento explícito via `hasExplicitSurveyConsent` (campo vazio bloqueia o envio).
- Validação, no servidor, de que o modelo pertence à categoria da agenda.
- Servidor Node de produção e container de agendador no `docker-compose.yml`.

## 4. Decisões de negócio em aberto

Duas regras ainda não foram decididas pela Petruz. Não as decida por conta própria; mantenha o comportamento atual e deixe o ponto fácil de alterar.

- **Escopo do consentimento.** Hoje o campo SAP `U_RecebePesquisa` é usado para NPS e para relacionamento, e campo vazio bloqueia o envio. Mantenha assim. Concentre a regra em uma única função para que uma futura separação por finalidade seja uma mudança em um só lugar.
- **Telefone do aniversário do contato.** Hoje a data vem de `ContactEmployees`, mas o telefone usado é o do parceiro (`pickPhone(bp)`). Mantenha assim e registre no resumo da execução (item 7) que o número usado é o do parceiro.

## 5. Itens a implementar

A ordem dos blocos é a ordem de execução. Faça um commit por item ou por pequeno grupo de itens relacionados.

### Bloco A — Comportamentos errados hoje

**1. Alerta de conexão repetido a cada minuto**

- Problema: `ConnectionCheckService.checkAllConnections()` é chamado em toda execução do cron. Com uma dependência fora do ar, grava um log de erro e envia um e-mail aos administradores a cada minuto.
- Esperado: o teste completo roda no máximo uma vez por dia. O alerta por e-mail é enviado quando uma integração passa de saudável para falha e quando volta ao normal, não a cada verificação. O último estado de cada integração e a data da última verificação ficam persistidos no banco.
- Pronto quando: duas chamadas seguidas do cron com o SAP indisponível geram um único e-mail e um único log de erro.

**2. Execuções sobrepostas do cron**

- Problema: `scripts/cron-scheduler.mjs` cancela a requisição após 55 s e chama de novo aos 60 s, mas o servidor continua processando a rodada anterior. A agenda só recebe `last_run_at` ao final, então uma segunda rodada reprocessa a mesma agenda e recarrega a base do SAP. Os índices únicos evitam mensagem duplicada, mas não evitam o trabalho repetido.
- Esperado: cada agenda é reservada de forma atômica no banco antes de ser processada (um `UPDATE ... WHERE` condicional, não leitura seguida de gravação). A reserva tem prazo de validade: se o processo cair, ela expira sozinha e a agenda volta a ser elegível. O reenvio de falhas também não pode rodar duas vezes em paralelo. A trava fica no servidor, para funcionar mesmo que dois agendadores sejam ligados por engano.
- Pronto quando: duas chamadas simultâneas do cron processam cada agenda uma única vez, e uma reserva abandonada é liberada após o prazo.

**3. Aniversários em dias não úteis**

- Problema: `SurveyProcessorService.processSchedules` retorna antes de avaliar as agendas em fins de semana e feriados, e a rotina de aniversário só procura quem faz aniversário na data corrente. Quem aniversaria em um sábado, domingo ou feriado nunca recebe a mensagem.
- Esperado: no primeiro dia útil seguinte, a rotina inclui os aniversários dos dias não úteis que ficaram para trás desde a última execução bem-sucedida. Vale para aniversário do contato e da empresa. Trate 29 de fevereiro em anos não bissextos (enviar em 28 de fevereiro ou 1º de março; escolha um e documente). A chave de deduplicação deve impedir duas mensagens ao mesmo cliente pelo mesmo aniversário.
- Pronto quando: um teste mostra que um aniversário de sábado é enviado na segunda-feira, uma única vez.

**4. Reenvio por categoria, com validade**

- Problema: `SurveyRetryService` reenvia qualquer registro `failed` após o intervalo configurado (24 h por padrão), inclusive mensagens de relacionamento. Uma mensagem de aniversário rejeitada pela Zenvia é reenviada no dia seguinte. O reenvio também monta as variáveis como se fosse NPS.
- Esperado: cada categoria tem uma janela de validade para reenvio. Dentro da janela, tenta de novo; fora dela, o registro é encerrado com um motivo claro e não é mais tentado. Valores iniciais sugeridos, configuráveis: NPS mantém a regra atual; aniversário só no mesmo dia; reativação e campanha pontual até 48 h. O reenvio de relacionamento usa as mesmas variáveis do envio original.
- Pronto quando: um teste mostra que um aniversário com falha não é reenviado no dia seguinte e que um NPS com falha continua sendo reenviado como hoje.

**5. Reativação com volume real**

- Problema: a rotina baixa cinco anos de notas com todas as linhas (`listClosedInvoices` com `maxRecords: 10000`) e aborta se passar do limite. Abortar é seguro, mas com o volume real a rotina tende a nunca rodar.
- Esperado: obter apenas a data da última compra e a quantidade de compras por cliente, sem baixar as linhas dos documentos. Avalie uma consulta agregada na Service Layer; não presuma que ela funciona neste ambiente. Implemente de forma que, se a agregação não estiver disponível, a rotina use paginação com seleção mínima de campos. Em qualquer caso, resultado incompleto continua bloqueando o envio.
- Pronto quando: a elegibilidade é calculada sem trazer `DocumentLines`, e um resultado truncado não gera envio.

**6. Limite de envios por execução**

- Problema: não há teto. No primeiro disparo de reativação, todos os inativos elegíveis recebem na mesma rodada.
- Esperado: limite configurável de envios por execução e por agenda, com ordenação previsível (por exemplo, por CardCode). O que exceder fica para a próxima execução, e o resumo informa quantos ficaram pendentes. Aproveite para incluir uma chave de pausa geral dos envios automáticos em Configurações.
- Pronto quando: com limite 50 e 120 elegíveis, a execução envia 50 e registra 70 restantes; com a pausa ligada, nada é enviado.

### Bloco B — Visibilidade para quem opera

**7. Resumo por execução com motivos de exclusão**

- Problema: em `relationship-processor.service.ts`, clientes sem consentimento, sem celular válido ou em subgrupo bloqueado são pulados com `continue`, sem registro. O operador não sabe por que poucos envios saíram.
- Esperado: cada execução de agenda grava um resumo com: elegíveis, enviados, falhas, já enviados (deduplicados), restantes pelo limite e excluídos por motivo (sem consentimento, telefone inválido, subgrupo bloqueado, não encontrado no SAP). O resumo aparece na tela de agendamentos ou no log do sistema. Não grave telefones completos no log.
- Pronto quando: após uma execução, é possível ver na interface quantos foram excluídos e por quê.

**8. Prévia da campanha pontual**

- Problema: CardCodes que não existem no SAP são descartados sem aviso, e a campanha é ativada sem conferência.
- Esperado: antes de ativar, uma etapa de prévia consulta o SAP e mostra: quantidade informada, encontrados, não encontrados (listados), sem consentimento, sem telefone válido, bloqueados por subgrupo e destinatários finais. A ativação exige confirmação após a prévia. A prévia não envia nada.
- Pronto quando: informar um CardCode inexistente o mostra como "não encontrado" antes de qualquer envio.

**9. Histórico com a mensagem realmente enviada**

- Problema: em relacionamento, `rendered_message` recebe o corpo cru do modelo (`template.body`), com as variáveis sem preencher.
- Esperado: gravar o texto final enviado. Quando o envio usa modelo aprovado da Zenvia (`zenvia_template_id`), gravar o texto equivalente com as variáveis preenchidas.
- Pronto quando: o histórico de um envio de relacionamento mostra o nome do cliente no lugar da variável.

**10. Recuperação de registros presos em `pending`**

- Problema: se o processo cair entre o envio e a gravação do resultado, o registro fica `pending` para sempre. Isso é intencional para não duplicar, mas falta uma forma de resolver.
- Esperado: registros `pending` há mais de um prazo configurável aparecem em uma lista para o operador. A conciliação usa o status recebido da Zenvia no webhook quando houver `zenvia_message_id`. Sem confirmação, o registro não volta automaticamente para `failed`; o operador decide entre marcar como enviado ou liberar para nova tentativa.
- Pronto quando: um registro pendente antigo aparece na lista e pode ser resolvido manualmente.

### Bloco C — Dados e operação

**11. Eventos de clique em estrutura própria**

- Problema: `campanha/acesso.ts` grava o contador de cliques dentro do campo `comment` e preenche `answered_at` no clique. Isso mistura clique com resposta, e a atualização por leitura seguida de gravação perde incrementos simultâneos.
- Esperado: tabela própria de eventos de clique (identificador do disparo, data e hora, indicação de prévia automática). O clique não altera `comment` nem `answered_at`. As métricas do painel passam a ler dessa tabela, distinguindo cliques totais e únicos. Os contadores já gravados em `comment` continuam legíveis; não apague dados antigos.
- Pronto quando: dois acessos simultâneos geram dois eventos e nenhum comentário é alterado.

**12. Migration nova reexecutável**

- Problema: em `20261130120000_relationship_dispatch_support.sql`, o `ADD CONSTRAINT surveys_dispatch_category_check` falha se a migration for executada de novo.
- Esperado: confirme com o responsável se essa migration já foi aplicada em algum banco. Se não foi, torne o trecho reexecutável. Se já foi, não edite o arquivo; faça o ajuste em uma migration nova.

**13. Modo de agendador explícito**

- Problema: `scripts/prod-server.mjs` liga um agendador interno sempre que `ENABLE_INTERNAL_CRON_SCHEDULER` não é `"false"`. Quem subir também o container `scheduler` sem essa variável fica com dois agendadores. Além disso, o agendador automático do modo de desenvolvimento foi removido de `src/server.ts`, e as agendas deixaram de disparar com `npm run dev`.
- Esperado: o agendador interno de produção fica desligado por padrão e só liga com a variável explicitamente em `"true"`. Em desenvolvimento, restaure o disparo automático do cron a cada minuto, como era antes. Documente no README qual é o modo oficial de cada ambiente. Com a trava do item 2, uma duplicidade acidental não causa dano.
- Pronto quando: `npm run dev` volta a executar as agendas sozinho, e a produção sem a variável não inicia o agendador interno.

**14. Testes dos fluxos de envio**

- Problema: os testes atuais (`tests/pilot-scope.test.ts`) cobrem regras isoladas. Os serviços de envio não são exercitados.
- Esperado: testes que chamem os serviços reais (`SurveyProcessorService`, `RelationshipProcessorService`, `SurveyRetryService`) com SAP, Zenvia e Supabase simulados. Cobrir no mínimo: consentimento, deduplicação, concorrência (item 2), aniversário em dia não útil (item 3), janela de reenvio (item 4), limite por execução (item 6) e resultado incompleto do SAP (item 5). Renomeie o arquivo de testes para não citar "piloto".
- Pronto quando: `npm test` executa esses cenários contra o código dos serviços, não contra réplicas da lógica dentro do teste.

## 6. Validação e entrega

Para cada item entregue:

- `npm run typecheck`, `npm test` e `npm run build` passam.
- Nenhuma tela, rota ou função de servidor existente foi removida.
- Um relato curto informa: arquivos alterados, migrations criadas, o que foi testado e o que não pôde ser testado sem ambiente real.

Ficam para o responsável do projeto, em homologação: aplicar as migrations, conferir os nomes reais dos campos SAP (consentimento, subgrupo, datas de aniversário), validar os modelos aprovados na Zenvia e fazer envios controlados para números internos.

## 7. Fora desta rodada

- Separar `surveys` em tabelas de pesquisa, disparo e entrega.
- Criar fila/outbox persistente.
- Regra de atribuição de recompra e revisão dos indicadores comerciais.
- Categoria de modelo como coluna própria no banco (hoje é inferida de `type` e do nome).
- Descontinuar a tabela `relationship_campaigns`.
- Dividir os arquivos JavaScript grandes do build.

Esses pontos são válidos, mas alteram a estrutura do sistema. Não os inicie sem pedido explícito.
