export type GuideImage =
  | "schedule-form"
  | "schedule-nps"
  | "schedule-winback"
  | "schedule-birthday"
  | "schedule-oneoff"
  | "manual-filter"
  | "manual-send"
  | "manual-test";

const palette = {
  bg: "#ffffff",
  panel: "#f8fafc",
  border: "#cbd5e1",
  text: "#334155",
  muted: "#64748b",
  accent: "#0f766e",
  accentSoft: "#ccfbf1",
  blue: "#2563eb",
  blueSoft: "#dbeafe",
  orange: "#c2410c",
  orangeSoft: "#ffedd5",
};

function Marker({
  n,
  x,
  y,
  color = palette.accent,
}: {
  n: string;
  x: number;
  y: number;
  color?: string;
}) {
  return (
    <g>
      <circle cx={x} cy={y} r="12" fill={color} />
      <text x={x} y={y + 4} textAnchor="middle" fill="white" fontSize="11" fontWeight="700">
        {n}
      </text>
    </g>
  );
}

function Field({
  x,
  y,
  width,
  label,
  value,
  n,
  color = palette.accent,
}: {
  x: number;
  y: number;
  width: number;
  label: string;
  value: string;
  n: string;
  color?: string;
}) {
  return (
    <g>
      <text x={x} y={y} fill={palette.text} fontSize="11" fontWeight="600">
        {label}
      </text>
      <rect
        x={x}
        y={y + 8}
        width={width}
        height="30"
        rx="5"
        fill={palette.bg}
        stroke={palette.border}
      />
      <text x={x + 9} y={y + 27} fill={palette.muted} fontSize="10">
        {value}
      </text>
      <Marker n={n} x={x + width - 8} y={y + 8} color={color} />
    </g>
  );
}

function ButtonShape({
  x,
  y,
  width,
  label,
  n,
  color = palette.accent,
}: {
  x: number;
  y: number;
  width: number;
  label: string;
  n: string;
  color?: string;
}) {
  return (
    <g>
      <rect x={x} y={y} width={width} height="30" rx="6" fill={color} />
      <text
        x={x + width / 2}
        y={y + 19}
        textAnchor="middle"
        fill="white"
        fontSize="10"
        fontWeight="700"
      >
        {label}
      </text>
      <Marker n={n} x={x + width + 15} y={y + 15} color={color} />
    </g>
  );
}

function Shell({
  title,
  children,
  height = 390,
}: {
  title: string;
  children: React.ReactNode;
  height?: number;
}) {
  return (
    <svg
      role="img"
      aria-label={title}
      viewBox={`0 0 720 ${height}`}
      className="block h-auto w-full rounded-lg border bg-white text-slate-700"
    >
      <rect
        x="1"
        y="1"
        width="718"
        height={height - 2}
        rx="12"
        fill={palette.panel}
        stroke={palette.border}
      />
      <rect x="1" y="1" width="718" height="42" rx="12" fill={palette.bg} stroke={palette.border} />
      <path d="M1 32h718v11H1z" fill={palette.bg} />
      <circle cx="20" cy="21" r="5" fill="#f87171" />
      <circle cx="38" cy="21" r="5" fill="#fbbf24" />
      <circle cx="56" cy="21" r="5" fill="#34d399" />
      <text x="76" y="25" fill={palette.text} fontSize="12" fontWeight="700">
        {title}
      </text>
      {children}
    </svg>
  );
}

function ScheduleForm() {
  return (
    <Shell title="Novo Agendamento de Disparo (WhatsApp)" height={460}>
      <Field
        x={28}
        y={66}
        width={650}
        label="Tipo de Disparo (Somente WhatsApp)"
        value="Selecione NPS, reativação, aniversário ou campanha pontual"
        n="1"
      />
      <Field
        x={28}
        y={122}
        width={650}
        label="Nome do Agendamento"
        value="Ex.: NPS semanal — sexta-feira"
        n="2"
      />
      <rect
        x="28"
        y="184"
        width="650"
        height="64"
        rx="8"
        fill={palette.accentSoft}
        stroke="#5eead4"
      />
      <Marker n="3" x={53} y={206} />
      <text x="75" y="208" fill={palette.text} fontSize="11" fontWeight="700">
        Campos específicos do tipo
      </text>
      <text x="75" y="229" fill={palette.muted} fontSize="10">
        Período NPS · Dias sem compra · Datas SAP · CardCodes e prévia
      </text>
      <Field
        x={28}
        y={272}
        width={650}
        label="Modelo de Mensagem WhatsApp"
        value="Somente modelos ativos e compatíveis com o disparo"
        n="4"
      />
      <Field x={28} y={328} width={310} label="Horário de Execução" value="08:00 — 18:00" n="5" />
      <Field
        x={370}
        y={328}
        width={308}
        label="Limite por Execução (opcional)"
        value="Vazio: usar padrão global"
        n="6"
        color={palette.blue}
      />
      <ButtonShape x={492} y={402} width={186} label="Salvar Agendamento" n="7" />
    </Shell>
  );
}

function ScheduleType({ kind }: { kind: "nps" | "winback" | "birthday" | "oneoff" }) {
  const title =
    kind === "nps"
      ? "Campos quando o tipo é NPS"
      : kind === "winback"
        ? "Campos quando o tipo é Reativação"
        : kind === "birthday"
          ? "Campos quando o tipo é Aniversário"
          : "Campos quando o tipo é Campanha Pontual";
  return (
    <Shell title={title} height={kind === "oneoff" ? 420 : 370}>
      {kind === "nps" && (
        <>
          <Field
            x={28}
            y={74}
            width={650}
            label="Período de Vendas SAP a Consultar"
            value="Ontem · Hoje · Semana · Mês"
            n="1"
          />
          <Field
            x={28}
            y={146}
            width={310}
            label="Dia da Semana (aparece em Semana)"
            value="Segunda a sexta-feira"
            n="2"
          />
          <Field
            x={368}
            y={146}
            width={310}
            label="Dia do Mês (aparece em Mês)"
            value="1 a 31"
            n="3"
          />
          <text x="30" y="230" fill={palette.muted} fontSize="11">
            O período define quais notas fiscais o SAP consulta.
          </text>
          <text x="30" y="250" fill={palette.muted} fontSize="11">
            Escolha um modelo NPS ativo e compatível.
          </text>
        </>
      )}
      {kind === "winback" && (
        <>
          <Field
            x={28}
            y={82}
            width={650}
            label="Considerar cliente inativo sem compra há (dias)"
            value="30 a 730 dias · Exemplo: 120"
            n="1"
          />
          <text x="30" y="162" fill={palette.text} fontSize="11" fontWeight="600">
            O sistema cruza o limite com o histórico de notas fiscais
          </text>
          <text x="30" y="184" fill={palette.muted} fontSize="11">
            e as regras de compras mínimas e carência de contato.
          </text>
          <rect
            x="28"
            y="220"
            width="650"
            height="56"
            rx="8"
            fill={palette.orangeSoft}
            stroke="#fdba74"
          />
          <text x="44" y="244" fill={palette.orange} fontSize="11" fontWeight="700">
            Não é a idade do cadastro nem o tempo desde a mensagem.
          </text>
          <text x="44" y="262" fill={palette.text} fontSize="10">
            A referência é a última venda válida registrada no SAP.
          </text>
        </>
      )}
      {kind === "birthday" && (
        <>
          <rect
            x="28"
            y="82"
            width="650"
            height="74"
            rx="8"
            fill={palette.accentSoft}
            stroke="#5eead4"
          />
          <Marker n="1" x={52} y={107} />
          <text x="74" y="108" fill={palette.text} fontSize="11" fontWeight="700">
            Tipo de aniversário
          </text>
          <text x="74" y="130" fill={palette.muted} fontSize="10">
            Contato: data em ContactEmployees · Empresa: campo UDF de fundação
          </text>
          <text x="30" y="198" fill={palette.text} fontSize="11" fontWeight="600">
            Não há campo de data neste formulário
          </text>
          <text x="30" y="220" fill={palette.muted} fontSize="11">
            O SAP precisa ter a data preenchida no campo esperado pela rotina.
          </text>
          <text x="30" y="242" fill={palette.muted} fontSize="11">
            Depois escolha modelo ativo de aniversário, horário e salve.
          </text>
        </>
      )}
      {kind === "oneoff" && (
        <>
          <Field
            x={28}
            y={65}
            width={650}
            label="Clientes da campanha (CardCode SAP)"
            value="C00001, C00002, C00003"
            n="1"
          />
          <ButtonShape
            x={470}
            y={125}
            width={205}
            label="Prévia no SAP"
            n="2"
            color={palette.blue}
          />
          <rect
            x="28"
            y="174"
            width="650"
            height="78"
            rx="8"
            fill={palette.blueSoft}
            stroke="#93c5fd"
          />
          <Marker n="3" x={52} y={198} color={palette.blue} />
          <text x="74" y="200" fill={palette.text} fontSize="11" fontWeight="700">
            Revise encontrados, consentimento, telefone e bloqueios
          </text>
          <text x="74" y="222" fill={palette.muted} fontSize="10">
            A prévia não envia mensagens; mostra a lista final elegível.
          </text>
          <rect
            x="28"
            y="273"
            width="650"
            height="45"
            rx="7"
            fill={palette.bg}
            stroke={palette.border}
          />
          <rect
            x="42"
            y="287"
            width="15"
            height="15"
            rx="3"
            fill={palette.bg}
            stroke={palette.border}
          />
          <text x="67" y="299" fill={palette.text} fontSize="10">
            Confirmo que revisei e autorizo a campanha para a lista final
          </text>
          <Marker n="4" x={648} y={296} color={palette.blue} />
          <text x="30" y="352" fill={palette.muted} fontSize="11">
            Depois: escolha modelo ativo, horário e salve.
          </text>
        </>
      )}
    </Shell>
  );
}

function ManualFilter() {
  return (
    <Shell title="Envio Manual — filtros de consulta" height={310}>
      <rect
        x="24"
        y="58"
        width="672"
        height="200"
        rx="10"
        fill={palette.bg}
        stroke={palette.border}
      />
      <text x="42" y="83" fill={palette.text} fontSize="12" fontWeight="700">
        Parâmetros de Consulta &amp; Disparo
      </text>
      <Field
        x={42}
        y={104}
        width={280}
        label="Período"
        value="Dia · Semana · Mês · Personalizado"
        n="1"
        color={palette.blue}
      />
      <ButtonShape x={42} y={210} width={104} label="Filtrar" n="2" color={palette.blue} />
      <ButtonShape x={470} y={210} width={180} label="Recarregar do SAP" n="3" />
    </Shell>
  );
}

function ManualSend() {
  return (
    <Shell title="Envio Manual — selecionar e disparar" height={370}>
      <rect
        x="24"
        y="58"
        width="672"
        height="150"
        rx="10"
        fill={palette.bg}
        stroke={palette.border}
      />
      <text x="42" y="82" fill={palette.text} fontSize="11" fontWeight="700">
        Notas fiscais encontradas
      </text>
      <rect x="42" y="96" width="638" height="28" fill={palette.panel} stroke={palette.border} />
      <rect
        x="52"
        y="104"
        width="13"
        height="13"
        rx="2"
        fill={palette.accentSoft}
        stroke={palette.accent}
      />
      <text x="77" y="114" fill={palette.text} fontSize="10">
        Marque somente as notas desejadas
      </text>
      <Marker n="1" x={653} y={110} />
      <Field
        x={42}
        y={150}
        width={330}
        label="Modelo de Mensagem (NPS)"
        value="Modelo ativo de NPS"
        n="2"
      />
      <ButtonShape x={443} y={160} width={190} label="Disparar (selecionadas)" n="3" />
      <rect
        x="24"
        y="227"
        width="672"
        height="112"
        rx="10"
        fill={palette.bg}
        stroke={palette.border}
      />
      <text x="42" y="252" fill={palette.text} fontSize="11" fontWeight="700">
        Resultado do Último Envio
      </text>
      <text x="42" y="276" fill={palette.accent} fontSize="10">
        ✓ Enviado
      </text>
      <text x="160" y="276" fill={palette.blue} fontSize="10">
        i Já enviada
      </text>
      <text x="292" y="276" fill={palette.orange} fontSize="10">
        ! Bloqueada ou falhou
      </text>
      <Marker n="4" x={653} y={252} />
    </Shell>
  );
}

function ManualTest() {
  return (
    <Shell title="Disparo de Teste (WhatsApp)" height={400}>
      <Field
        x={28}
        y={66}
        width={650}
        label="1. Tipo de Envio"
        value="NPS · Aniversário · Campanha · Descadastro"
        n="1"
        color={palette.blue}
      />
      <Field
        x={28}
        y={124}
        width={310}
        label="2. Número do WhatsApp (com DDD)"
        value="(91) 98888-7777"
        n="2"
        color={palette.blue}
      />
      <Field
        x={368}
        y={124}
        width={310}
        label="3. O que testar no NPS"
        value="Fluxo completo ou pergunta específica"
        n="3"
        color={palette.blue}
      />
      <rect
        x="28"
        y="195"
        width="650"
        height="85"
        rx="8"
        fill={palette.blueSoft}
        stroke="#93c5fd"
      />
      <Marker n="4" x={52} y={220} color={palette.blue} />
      <text x="74" y="222" fill={palette.text} fontSize="11" fontWeight="700">
        4. Confira a prévia da mensagem e o modelo
      </text>
      <text x="74" y="244" fill={palette.muted} fontSize="10">
        Dados de exemplo no teste completo · número controlado pela equipe
      </text>
      <ButtonShape
        x={450}
        y={326}
        width={228}
        label="Enviar Teste Agora"
        n="5"
        color={palette.blue}
      />
    </Shell>
  );
}

export function HelpIllustration({ type }: { type: GuideImage }) {
  const diagram = {
    "schedule-form": <ScheduleForm />,
    "schedule-nps": <ScheduleType kind="nps" />,
    "schedule-winback": <ScheduleType kind="winback" />,
    "schedule-birthday": <ScheduleType kind="birthday" />,
    "schedule-oneoff": <ScheduleType kind="oneoff" />,
    "manual-filter": <ManualFilter />,
    "manual-send": <ManualSend />,
    "manual-test": <ManualTest />,
  }[type];

  return (
    <figure className="mt-4 space-y-2">
      {diagram}
      <figcaption className="text-[11px] leading-5 text-muted-foreground">
        Mapa visual da tela: os números destacam os campos e ações descritos acima.
      </figcaption>
    </figure>
  );
}
