# Documentação Completa — Petruz Conecta (NPS, Relacionamento & Recorrência)

**Domínio Oficial de Produção:** `https://nps.petruz.com`  
**Stack Principal:** React 19 + TanStack Start / Router (SSR) + TypeScript + Tailwind CSS 4 + Supabase (PostgreSQL, Auth & RLS) + SAP Business One (Service Layer v2) + Zenvia WhatsApp API v2 + Nodemailer (SMTP).

---

## 1. Finalidade da Aplicação

O **Petruz Conecta** é a plataforma corporativa da **Petruz Fruity** para **gestão automatizada de Pesquisas de Satisfação (NPS)**, **Relacionamento Ativo com Clientes B2B/B2C via WhatsApp** e **Medição de Recorrência Comercial no SAP Business One**.

A aplicação integra-se diretamente à **Service Layer do SAP Business One** e à **API Oficial do WhatsApp (Zenvia / Meta)** para cumprir quatro objetivos centrais:

1. **Pesquisa de Satisfação Pós-Venda (NPS):**
   - Consultar notas fiscais de saída faturadas no SAP Business One (`Invoices`), validar o telefone celular e o consentimento LGPD do Parceiro de Negócios (`BusinessPartners.U_RecebePesquisa`) e disparar pesquisas de 0 a 10 via WhatsApp (com transbordo opcional para E-mail quando o WhatsApp é rejeitado).
   - Processar automaticamente as notas e comentários respondidos pelos clientes via webhook da Zenvia ou página pública assinada, enviando respostas automáticas personalizadas conforme a faixa da nota (Detrator `0–6`, Neutro `7–8`, Promotor `9–10`).
2. **Reativação de Clientes Inativos ("Dias sem Comprar" / Winback) com Medição de Recorrência no SAP:**
   - Identificar e contatar clientes que estão há $N$ dias sem faturar novos pedidos no SAP (configurável em **Configurações > Geral**, padrão de `120 dias`).
   - Medir automaticamente no **Painel Geral** se, desde o dia em que a mensagem de *"Dias sem Comprar"* foi enviada via WhatsApp, **a data de compra do cliente no SAP mudou** (indicando que o cliente voltou a comprar após o disparo), calculando a **Taxa de Recorrência (%)**, o total de novas Notas Fiscais geradas, o tempo até a recompra e o valor faturado (`R$`).
3. **Mensagens de Aniversário (Cliente & Empresa Parceira):**
   - Disparar felicitações via WhatsApp na data de aniversário do contato principal ou aniversário de fundação da empresa parceira cadastrada no SAP.
   - Acompanhar os gráficos de **Totais de Envios do Mês Vigente**, **Geral de Envios por Mês do Ano Vigente (`Jan` a `Dez`)** e a efetividade por cliques no link rastreável (`{{link_interacao}}`).
4. **Outras Campanhas & Comunicados Pontuais via WhatsApp:**
   - Centralizar o cadastro de modelos e agendamentos de campanhas no WhatsApp, medindo a efetividade através do link rastreável único por destinatário (`{{link_interacao}}`), além dos gráficos de envios do mês vigente e dos 12 meses do ano vigente.

---

## 2. Possibilidades e Funcionalidades por Tela

### 2.1. Painel Geral (`/`)
Localizado no topo do menu lateral esquerdo, o **Painel Geral** concentra todos os indicadores em uma única tela e abre por padrão na visão de **NPS (Satisfação)**, permitindo alternar instantaneamente entre as 4 frentes:

- **1. NPS (Satisfação) *(Padrão)*:**
  - **Cards:** Índice NPS Geral (`-100` a `+100`), Disparos WhatsApp (total e enviados hoje), Avaliações Recebidas (`Promotores • Neutros • Detratores`) e Falhas de Envio.
  - **Gráficos:** Distribuição de Notas (`0` a `10`), Classificação NPS (Pizza) e Volume Diário de Envios e Respostas (Últimos 15 dias).
- **2. Dias sem Comprar (Reativação):**
  - **Cards:** **Compra Nova (Recorrência SAP)** (quantidade e `%` de clientes cuja data de compra no SAP mudou após receberem a mensagem de WhatsApp + novas NFs e valor faturado em `R$`), Disparos WhatsApp, Respostas/Interações e Falhas de Envio.
  - **Gráfico:** Volume Diário de Envios, Respostas e **Compras Novas (Recorrência)** nos últimos 15 dias.
  - **Tabela de Recorrência SAP:** Lista detalhada dos clientes que voltaram a comprar após o disparo (Cliente, Data da Mensagem WhatsApp, Nova NF no SAP, Nova Data de Compra, Dias até a Recompra e Valor da Nova Compra).
- **3. Mensagens de Aniversário:**
  - **Barra de Efetividade por Link Rastreável (`{{link_interacao}}`):** Quantidade de **Acessos no Link** e **% de Efetividade**.
  - **Gráfico 1:** **Totais de Envios do Mês Vigente** (barras diárias com quantitativo no topo e badge do total no mês).
  - **Gráfico 2:** **Geral de Envios — Por Mês do Ano Vigente** (barras para os 12 meses `Jan`–`Dez` do ano vigente com quantitativo acima de cada barra e badge do total geral acumulado).
- **4. Outras Campanhas:**
  - **Barra de Efetividade por Link Rastreável (`{{link_interacao}}`):** Quantidade de **Acessos no Link** e **% de Efetividade**.
  - **Gráfico 1:** **Totais de Envios do Mês Vigente** (barras diárias com quantitativo no topo e total no mês).
  - **Gráfico 2:** **Geral de Envios — Por Mês do Ano Vigente** (barras para os 12 meses `Jan`–`Dez` do ano vigente com quantitativo acima de cada barra e total geral acumulado).

### 2.2. Envio Manual (`/vendas`)
- Consulta Notas Fiscais de Saída (`Invoices`) diretamente na Service Layer do SAP B1 por filtro de data (Diário, Semanal, Mensal, Anual ou Período Personalizado), filial e busca textual.
- Verifica em tempo real o cadastro do Parceiro de Negócios no SAP (telefone celular formatado em E.164, vendedor, filial e status de Opt-Out `U_RecebePesquisa`).
- Permite selecionar notas individualmente ou em lote, escolher qualquer modelo ativo e realizar o disparo imediato via WhatsApp.

### 2.3. Pesquisas Realizadas (`/pesquisas`)
- Histórico unificado de **todos os disparos realizados** pela empresa via WhatsApp.
- **Filtros avançados:**
  - **Tipo de Disparo / Pesquisa:** `Todos os Disparos`, `📊 Pesquisa NPS`, `🔄 Dias sem Comprar`, `🎂 Mensagens de Aniversário`, `💬 Outras Campanhas`.
  - **Período:** Diário, Semanal, Mensal, Anual, Personalizado ou Todas as Datas.
  - **Filial SAP e Busca Rápida:** Por nome/código do cliente, número da NF, contato, telefone ou vendedor.
  - **Abas de Status:** `Todas`, `Respondidas`, `Enviadas`, `Pendentes` e `⚠️ Falhas`.
- **Ações operacionais:** Recarregar telefone do SAP (individual ou em lote), reenviar mensagem WhatsApp para falhas e exportar para CSV (com auditoria em `system_logs`).

### 2.4. Modelos de Mensagens (`/templates`)
- Central única para cadastro e gestão de **todos os textos e templates Zenvia WhatsApp** (`Todos`, `NPS`, `Relacionamento`):
  - **NPS:** Pergunta Inicial Pós-Venda, Resposta Automática por Faixa de Notas (`0–10`) e Confirmação de Descadastro (`SAIR`).
  - **Relacionamento:** Reativação de Clientes Inativos, Aniversário do Cliente, Aniversário da Empresa Parceira e Mensagem Pontual / Campanha.
- **Variáveis dinâmicas suportadas:** `{{nome}}`, `{{cliente}}`, `{{numero_nf}}`, `{{data}}` e **`{{link_interacao}}`** (link único rastreável por destinatário para medir cliques e efetividade).

### 2.5. Central de Agendamentos (`/agendamentos`)
- Central única para criação, ativação/pausa, edição de horário e exclusão de **todos os agendamentos automáticos de WhatsApp** (`Todos`, `Pesquisa NPS`, `Relacionamento`).
- Restrita automaticamente a dias úteis (Segunda a Sexta, exceto feriados nacionais) e horário comercial (`08:00` às `18:00`, fuso `America/Belem`).

### 2.6. Usuários (`/usuarios`) e Configurações (`/configuracoes`)
- **Usuários (`/usuarios`):** Criação de contas, troca transacional de papel (`Supervisor` / `Operador`), aprovação/desativação (`approved`, `pending`, `disabled`) e redefinição de senha.
- **Configurações (`/configuracoes`):**
  - **Geral:** Subgrupos SAP Bloqueados, **Reativação de Clientes Inativos** (`winback_enabled`, `inactivity_days_threshold`, `winback_cooldown_days`, `winback_min_historical_orders`) e Regras de Reenvio/Contingência.
  - **Diagnóstico:** Teste de conexão com SAP Service Layer, Zenvia WhatsApp e SMTP.
  - **Logs do Sistema:** Auditoria e exportação de `system_logs`.

---

## 3. Mapa de Arquivos e Diretórios

- **Entrada do Servidor e Configuração:**
  - `src/server.ts` — Handler SSR principal, validação de boot e injeção de cabeçalhos/nonces CSP.
  - `src/core/config/env.server.ts` — Schema Zod do ambiente do servidor e resolução de URL segura.
  - `src/core/config/sap.config.ts`, `zenvia.config.ts`, `email.config.ts` — Credenciais de integração.
- **Segurança e Utilitários:**
  - `src/core/security/http-safety.ts` — CSP com nonce dinâmico, HSTS e leitura limitada de payload (`readLimitedBody`).
  - `src/core/security/rate-limiter.ts` — Rate limiter em 2 camadas (memória + PostgreSQL RPC `check_rate_limit`) com modo fail-safe e alerta operacional.
  - `src/core/security/survey-token.ts` — Assinatura e verificação HMAC-SHA256 timing-safe para links de NPS e `{{link_interacao}}`.
  - `src/core/utils/date.utils.ts` & `phone.utils.ts` — Regras de dias úteis/feriados, horário comercial e validação de celular E.164.
- **Integrações:**
  - `src/integrations/sap/sap-client.server.ts` — Cliente SAP Business One Service Layer v2.
  - `src/integrations/zenvia/zenvia.server.ts` — Cliente Zenvia WhatsApp API v2 e construtor de variáveis de template.
  - `src/integrations/supabase/auth-middleware.ts`, `client.ts`, `client.server.ts`, `types.ts` — Clientes Supabase e middleware que exige `profile.status === "approved"`.
  - `src/integrations/email/email.server.ts` & `email-template.ts` — Disparo SMTP e template de e-mail.
- **Rotas e Endpoints Públicos:**
  - `src/routes/_authenticated/route.tsx` — Layout autenticado e menu lateral esquerdo.
  - `src/routes/_authenticated/index.tsx` (`/`) — Painel Geral.
  - `src/routes/_authenticated/vendas.tsx` (`/vendas`) — Envio Manual.
  - `src/routes/_authenticated/pesquisas.tsx` (`/pesquisas`) — Pesquisas Realizadas.
  - `src/routes/_authenticated/templates.tsx` (`/templates`) — Modelos de Mensagens.
  - `src/routes/_authenticated/agendamentos.tsx` (`/agendamentos`) — Central de Agendamentos.
  - `src/routes/_authenticated/usuarios.tsx` (`/usuarios`) — Gestão de Usuários.
  - `src/routes/_authenticated/configuracoes.tsx` (`/configuracoes`) — Configurações do Sistema.
  - `src/routes/api/public/zenvia/webhook.ts` — Webhook oficial da Zenvia (respostas, status e Opt-Out).
  - `src/routes/api/public/nps/responder.ts` — Página pública de confirmação e comentário NPS.
  - `src/routes/api/public/campanha/acesso.ts` — Endpoint de contabilização de cliques do link rastreável (`{{link_interacao}}`).
  - `src/routes/api/public/cron/run.ts` — Endpoint de execução das rotinas agendadas.
- **Módulos de Negócio (`src/features/`) e Serviços (`src/server/services/`):**
  - `src/features/dashboard/` — `dashboard.functions.ts`, `DashboardView.tsx`, `MetricCards.tsx`, `TimelineChart.tsx`, `ScoreDistributionChart.tsx`, `NpsCategoryChart.tsx`.
  - `src/features/sales/` — `sales.functions.ts`, `SalesView.tsx`, `SalesTable.tsx`, `SalesFilterBar.tsx`.
  - `src/features/surveys/` — `surveys.functions.ts`, `SurveysView.tsx`, `SurveysTable.tsx`, `StatusBadge.tsx`, `ScoreBadge.tsx`.
  - `src/features/templates/` — `templates.functions.ts`, `TemplatesView.tsx`, `TemplateModal.tsx`, `types.ts`.
  - `src/features/schedules/` — `schedules.functions.ts`, `SchedulesView.tsx`, `ScheduleModal.tsx`, `types.ts`.
  - `src/features/settings/` — `settings.functions.ts`, `SettingsView.tsx`, `GeneralSettingsTab.tsx`, `ConnectionsTab.tsx`, `SystemLogsTab.tsx`.
  - `src/features/users/` & `src/features/auth/` — Gestão de usuários, papéis, login e perfil.
  - `src/server/services/` — `survey-processor.service.ts`, `survey-retry.service.ts`, `connection-check.service.ts`, `log-cleanup.service.ts`.
- **Banco de Dados (`supabase/migrations/`):**
  - `20261109120000_security_hardening.sql` — Políticas RLS exigindo `is_approved_user`, deduplicação de webhooks, unicidade de pesquisas por NF/ambiente e rate limit distribuído.
  - `20261117140000_relationship_campaigns.sql` — Parâmetros de Reativação de Clientes Inativos em `app_settings` e suporte centralizado a todos os tipos de agendamento em `schedules`.
- **Execução em Produção e Agendador (`scripts/` e Docker):**
  - `scripts/prod-server.mjs` — Servidor HTTP de produção (`npm start`), substituindo `vite preview`. Serve os assets estáticos de `dist/client` com cache imutável e delega SSR e rotas de API ao bundle `dist/server/server.js`.
  - `scripts/cron-scheduler.mjs` — Agendador dedicado de produção (`npm run cron:worker`) que aciona `POST /api/public/cron/run` autenticado com `x-cron-key: CRON_SECRET`.
  - `tests/pilot-scope.test.ts` — Suíte de testes automatizados do escopo do piloto de NPS (`npm test`).

---

## 4. Execução em Produção e Operação do Agendador (Cron)

### 4.1. Servidor de Produção (`scripts/prod-server.mjs`)
Em produção, a aplicação **não utiliza `vite preview`** nem depende de rotinas do servidor de desenvolvimento (`vite dev`). O comando de inicialização de produção é:

```bash
npm run build
npm start
# Equivale a: node scripts/prod-server.mjs
```

- **Porta e Host:** Controlados por `PORT` (padrão `3000`) e `HOST` (padrão `0.0.0.0`).
- **Assets Estáticos e SSR:** Arquivos gerados em `dist/client/assets/*` são servidos com `Cache-Control: public, max-age=31536000, immutable`, enquanto chamadas dinâmicas e de API são processadas pelo handler SSR compilado em `dist/server/server.js`.

### 4.2. Agendador de Produção (`scripts/cron-scheduler.mjs`)
Os envios automáticos de pesquisas NPS e as retentativas de pesquisas com falha são disparados por um agendador real de produção que chama o endpoint `POST /api/public/cron/run`:

- **Frequência:** A cada **60 segundos** (`CRON_INTERVAL_MS=60000`, mínimo permitido de `15000ms`), com verificação interna de janela comercial (`08:00` às `18:00`, Segunda a Sexta, exceto feriados nacionais, no fuso `America/Belem`) e proteção contra sobreposição de ciclos (`isRunning`).
- **Autenticação:** O agendador envia o cabeçalho HTTP `x-cron-key: <CRON_SECRET>` (ou `Authorization: Bearer <CRON_SECRET>`). O endpoint `/api/public/cron/run` valida a chave com comparação *timing-safe* (`crypto.timingSafeEqual`) e aplica *rate limiting* distribuído antes de iniciar o processamento.
- **Modos de Operação em Produção:**
  1. **Docker Compose (Serviço Dedicado `scheduler`):**
     No arquivo `docker-compose.yml`, o serviço `scheduler` executa `node scripts/cron-scheduler.mjs` em container isolado apontando para `CRON_TARGET_URL=http://app:3000/api/public/cron/run`, enquanto o container `app` define `ENABLE_INTERNAL_CRON_SCHEDULER=false` para evitar disparos duplicados.
  2. **Processo Único (Node.js Standalone / PM2 / Systemd):**
     Ao executar apenas `npm start` (`node scripts/prod-server.mjs`), o servidor ativa automaticamente o agendador interno de produção após o `listen` (a menos que `ENABLE_INTERNAL_CRON_SCHEDULER=false` esteja definido). Alternativamente, pode-se rodar o worker em processo separado via `npm run cron:worker`.
  3. **Agendador Externo (Crontab / Kubernetes CronJob):**
     Caso se utilize um agendador externo de infraestrutura, defina `ENABLE_INTERNAL_CRON_SCHEDULER=false` e configure a chamada a cada minuto:
     ```bash
     curl -fsS -X POST "https://nps.petruz.com/api/public/cron/run" \
       -H "x-cron-key: ${CRON_SECRET}" \
       -H "Content-Type: application/json"
     ```

---

## 5. Regras Operacionais do Petruz Conecta

1. **Frentes preservadas:** o produto reúne NPS e relacionamento via WhatsApp. As rotinas de relacionamento não são ocultadas nem bloqueadas; cada tipo usa um modelo e um agendamento próprios.
2. **Reenvio seguro de falhas:** o registro é reservado atomicamente (`failed` → `pending`) antes do reenvio manual ou automático. Se o provedor confirmar o envio e a gravação do status falhar, o registro permanece pendente e não volta a falha automaticamente, evitando uma duplicidade imediata. Esse estado precisa ser monitorado e reconciliado operacionalmente.
3. **Consentimento explícito:** o campo SAP `U_RecebePesquisa`/`U_U_RecebePesquisa` precisa indicar aceite (`1`, `S`, `SIM`, `Y` ou `YES`). Campo vazio, nulo ou `0` bloqueia qualquer disparo automático, inclusive relacionamento.
4. **Destinatários e dados:** campanhas pontuais exigem uma lista explícita de CardCodes SAP. Aniversário da empresa exige configurar o nome técnico do campo SAP `U_...` que contém a data. Aniversário do contato depende de uma data de nascimento disponível em `ContactEmployees`.
5. **Trilha unificada:** `surveys` armazena o histórico de NPS e relacionamento, com categoria do disparo, agenda e data para permitir deduplicação, consulta e análise.
6. **Validação antes de produção:** a implementação deve ser validada com os nomes reais dos campos SAP e templates aprovados na Zenvia, primeiro em homologação e com poucos destinatários autorizados.

> A migration `20261117140000_relationship_campaigns.sql` cria a tabela histórica `relationship_campaigns`, mas o fluxo implementado usa `schedules` como origem das rotinas e `surveys` como histórico unificado. Antes de remover essa tabela, confirme se a migration já foi aplicada e se há dados em produção; a limpeza deve ser uma migration posterior de depreciação, nunca uma remoção local silenciosa.