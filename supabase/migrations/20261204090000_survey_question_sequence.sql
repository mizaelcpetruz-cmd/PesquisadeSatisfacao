-- Pesquisa de satisfação em sequência (6 perguntas, notas de 1 a 10). Aditiva e reexecutável.

ALTER TABLE public.surveys
  ADD COLUMN IF NOT EXISTS survey_step SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS answers JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS survey_sequence_config JSONB DEFAULT NULL;

COMMENT ON COLUMN public.surveys.survey_step IS '0 = saudação enviada, 1 a 6 = aguardando pergunta N, 7 = aguardando comentário, 8 = encerrada';
COMMENT ON COLUMN public.surveys.answers IS 'Nota de 1 a 10 por pergunta; null = não se aplica';

-- Saudação pronta para vincular ao template aprovado na Zenvia.
-- O trecho [6 PERGUNTAS] no nome é o que ativa a sequência.
INSERT INTO public.message_templates (id, name, body, type, is_default)
VALUES (
  '00000000-0000-0000-0000-000000000006'::uuid,
  '[6 PERGUNTAS] Saudação da Pesquisa de Satisfação',
  E'Olá, {{nome}}! Obrigado por comprar com a Petruz. Queremos saber como foi sua experiência com o pedido da NF {{numero_nf}}.\n\nSão 6 perguntas rápidas. Responda cada uma com uma nota de 1 (muito insatisfeito) a 10 (muito satisfeito).\n\nToque no botão Começar para iniciar ou responda SAIR para não receber novas pesquisas.',
  'pesquisa',
  false
)
ON CONFLICT (id) DO NOTHING;
