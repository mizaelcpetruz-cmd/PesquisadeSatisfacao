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

-- Modelos padrão iniciais para NPS Fornecedor
INSERT INTO public.message_templates (id, name, body, type, is_default, audience_type)
SELECT
  '00000000-0000-0000-0000-000000000007',
  '[FORNECEDOR] [6 PERGUNTAS] Saudação NPS Fornecedor',
  'Olá, {{nome_contato}}! Obrigado pela parceria com a Petruz no pedido de compra {{numero_pedido}}.

São perguntas rápidas. Responda cada uma com uma nota de 1 (muito insatisfeito) a 10 (muito satisfeito).

Toque no botão Começar para iniciar ou responda SAIR para não receber novas pesquisas.',
  'pesquisa',
  true,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE id = '00000000-0000-0000-0000-000000000007'
     OR (audience_type = 'supplier' AND type = 'pesquisa')
);

INSERT INTO public.message_templates (name, body, type, is_default, audience_type)
SELECT
  '[FORNECEDOR] Encerramento / Descadastro (SAIR)',
  'Seu número foi descadastrado das pesquisas de fornecedores da Petruz. Agradecemos pela atenção e parceria!',
  'resposta_ruim',
  false,
  'supplier'
WHERE NOT EXISTS (
  SELECT 1 FROM public.message_templates
  WHERE audience_type = 'supplier' AND name ILIKE '%SAIR%'
);
