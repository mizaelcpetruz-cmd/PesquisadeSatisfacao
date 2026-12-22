-- Suporte ao módulo independente de NPS de Fornecedores no Petruz Conecta

ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS audience_type TEXT NOT NULL DEFAULT 'customer';

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS audience_type TEXT NOT NULL DEFAULT 'customer';

ALTER TABLE public.surveys
  ADD COLUMN IF NOT EXISTS audience_type TEXT NOT NULL DEFAULT 'customer';

CREATE INDEX IF NOT EXISTS idx_message_templates_audience
  ON public.message_templates(audience_type, type);

CREATE INDEX IF NOT EXISTS idx_schedules_audience
  ON public.schedules(audience_type, enabled);

CREATE INDEX IF NOT EXISTS idx_surveys_audience_type
  ON public.surveys(audience_type, environment, created_at DESC);

-- Modelos padrão iniciais para NPS Fornecedor (escala 0 a 10)
INSERT INTO public.message_templates (name, body, type, is_default, audience_type)
SELECT
  '[FORNECEDOR] Pesquisa NPS - Mensagem Inicial',
  'Olá, {{nome_contato}}! Como foi sua experiência com a Petruz no pedido de compra {{numero_pedido}}? De 0 a 10, quanto você recomendaria a Petruz como parceira comercial? Sua opinião é muito importante para nós.',
  'fornecedor_inicial',
  true,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE audience_type = 'supplier' AND type = 'fornecedor_inicial'
);

INSERT INTO public.message_templates (name, body, type, min_score, max_score, is_default, audience_type)
SELECT
  '[FORNECEDOR] Resposta Notas 0 a 6 (Detratores)',
  'Agradecemos pela sua avaliação, {{nome_contato}}. Sentimos muito que sua experiência no pedido {{numero_pedido}} não tenha sido ideal. Pode nos contar o que aconteceu para melhorarmos nossa parceria?',
  'fornecedor_intervalo',
  0,
  6,
  false,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE audience_type = 'supplier' AND type = 'fornecedor_intervalo' AND min_score = 0 AND max_score = 6
);

INSERT INTO public.message_templates (name, body, type, min_score, max_score, is_default, audience_type)
SELECT
  '[FORNECEDOR] Resposta Notas 7 a 8 (Neutros)',
  'Obrigado pela sua nota, {{nome_contato}}! Sua avaliação sobre o pedido {{numero_pedido}} nos ajuda a evoluir continuamente nossa parceria com a {{fornecedor}}.',
  'fornecedor_intervalo',
  7,
  8,
  false,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE audience_type = 'supplier' AND type = 'fornecedor_intervalo' AND min_score = 7 AND max_score = 8
);

INSERT INTO public.message_templates (name, body, type, min_score, max_score, is_default, audience_type)
SELECT
  '[FORNECEDOR] Resposta Notas 9 a 10 (Promotores)',
  'Muito obrigado pela excelente avaliação, {{nome_contato}}! Ficamos muito felizes com a parceria com a {{fornecedor}} no pedido {{numero_pedido}}. Conte sempre com a Petruz!',
  'fornecedor_intervalo',
  9,
  10,
  false,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE audience_type = 'supplier' AND type = 'fornecedor_intervalo' AND min_score = 9 AND max_score = 10
);

INSERT INTO public.message_templates (name, body, type, is_default, audience_type)
SELECT
  '[FORNECEDOR] Encerramento / Descadastro (SAIR)',
  'Seu número foi descadastrado das pesquisas de fornecedores da Petruz. Agradecemos pela atenção e parceria!',
  'fornecedor_sair',
  true,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE audience_type = 'supplier' AND type = 'fornecedor_sair'
);
