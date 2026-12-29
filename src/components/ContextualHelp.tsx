import { useMemo, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { BookOpen, Search, LifeBuoy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HelpIllustration, type GuideImage } from "@/components/HelpIllustration";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type HelpItem = { question: string; answer: string; image?: GuideImage };

const HELP: Record<string, { title: string; intro: string; items: HelpItem[] }> = {
  "/": {
    title: "Painel Geral",
    intro: "Use este painel para acompanhar pesquisas NPS e campanhas de relacionamento.",
    items: [
      {
        question: "Como consultar os resultados de um período?",
        answer:
          "Use os filtros de data e categoria no topo do painel e aplique a consulta. Os cards, gráficos e tabelas passam a refletir o recorte selecionado. Se algum dado parecer desatualizado, atualize a consulta.",
      },
      {
        question: "Como interpretar o NPS?",
        answer:
          "O NPS é a porcentagem de promotores (notas 9 e 10) menos a porcentagem de detratores (notas de 0 a 6). Notas 7 e 8 são neutras. Acompanhe também o volume de respostas, pois poucos respondentes podem distorcer a leitura.",
      },
      {
        question: "O que significam envios, respostas e falhas?",
        answer:
          "Envios representam mensagens registradas no recorte; respostas indicam interações recebidas; falhas são tentativas que não foram concluídas com sucesso. Para investigar uma falha individual, abra Consultar Pesquisas e filtre os registros.",
      },
      {
        question: "Como funciona a recorrência de compra?",
        answer:
          "Nas campanhas de reativação, o painel identifica clientes cuja compra no SAP ocorreu depois do contato. A tabela detalha a nova nota fiscal, o valor e o tempo até a recompra.",
      },
      {
        question: "O que mostram os gráficos de campanhas?",
        answer:
          "Eles resumem o desempenho por tipo de campanha e período. Use os filtros para analisar NPS, reativação, aniversários ou outras campanhas separadamente.",
      },
    ],
  },
  "/vendas": {
    title: "Envio Manual",
    intro:
      "Manual operacional para consultar notas fiscais no SAP e disparar pesquisas NPS manualmente.",
    items: [
      {
        question: "1. Como consultar as notas fiscais no SAP?",
        image: "manual-filter",
        answer:
          "Escolha a granularidade: dia, semana, mês, ano ou período personalizado. Informe a data/intervalo e clique em Filtrar. O sistema consulta SAP Business One > Invoices (notas fiscais de saída) pela data DocDate. Recarregar do SAP força nova busca para o período aplicado.\n\nSó entram documentos fechados, não cancelados nem estornados, sem devolução vinculada e classificados como operação efetiva de venda. Notas em aberto, canceladas, devolvidas e operações que não sejam venda ficam fora. O filtro usa a data do documento (DocDate).",
      },
      {
        question: "2. Quais dados são lidos do SAP?",
        answer:
          "Do cabeçalho Invoices vêm número/data da nota, valor, CardCode/CardName do cliente, filial e código do vendedor. O vendedor é resolvido pelo código SalesPersonCode. Pelo CardCode, o sistema consulta BusinessPartners para obter nome do contato, telefone, e-mail, grupo/subgrupo e consentimento U_RecebePesquisa.\n\nOrdem de telefone: Cellular, depois Phone1 e Phone2. O número precisa ser celular válido. Se o cadastro mudou, use a ação de atualizar contato na linha para consultar novamente o parceiro no SAP.",
      },
      {
        question: "3. Como disparar para uma ou mais notas?",
        image: "manual-send",
        answer:
          "1) Filtre o período e revise as notas exibidas. 2) Marque a caixa das notas desejadas; selecionar todas inclui todas as linhas carregadas. 3) Escolha um modelo ativo da categoria NPS. 4) Clique em Disparar (o número no botão é a quantidade selecionada). 5) Leia Resultado do Último Envio, que informa o resultado por nota.\n\nO servidor revalida as regras na hora do envio. Selecionar a nota não força o envio se ela não for elegível.",
      },
      {
        question: "4. O que o envio manual considera antes de enviar?",
        answer:
          "• Consentimento: U_RecebePesquisa no cadastro SAP precisa ter um valor afirmativo reconhecido (por exemplo, 1, S, SIM, Y ou YES). Campo vazio, 0 ou valor desconhecido bloqueia.\n• Telefone: precisa haver celular brasileiro válido; o sistema usa Cellular, Phone1 ou Phone2.\n• Duplicidade: não envia se a mesma nota já estiver pendente, enviada, respondida ou enviada por e-mail no ambiente atual.\n• Horário: para clientes, apenas dias úteis, das 08:00 às 18:00 no fuso de Belém; fins de semana e feriados são bloqueados.\n• Modelo e integração: precisa de modelo NPS ativo e compatível, além de SAP/Zenvia disponíveis.",
      },
      {
        question: "5. O que pode não aparecer ou causar erro?",
        answer:
          "A nota não aparece se estiver fora do intervalo, aberta, cancelada/estornada, devolvida ou não for operação efetiva de venda. Se o SAP falhar, a busca completa apresenta erro; atualize uma vez e, se persistir, registre o período e encaminhe ao responsável.\n\nNa tentativa de envio, consentimento ausente/negativo, celular inválido e duplicidade bloqueiam o disparo. Rejeição da Zenvia, template inválido ou falha de rede aparecem como falha por nota. Corrija cadastro/modelo/integração antes de tentar de novo. Se o status ficou pendente, não repita imediatamente: pode significar que a Zenvia recebeu a mensagem, mas a confirmação não foi registrada.",
      },
      {
        question: "6. Como testar sem atingir o cliente da nota?",
        image: "manual-test",
        answer:
          "Clique em Disparo de Teste, escolha NPS e informe um telefone controlado pela equipe, com DDD. Escolha Fluxo completo ou uma pergunta específica. No fluxo completo, preencha os dados fictícios (cliente e número da NF), confira a prévia e clique em Enviar Teste Agora. Depois responda no WhatsApp para validar a sequência e os botões.\n\nO teste não busca nota real nem altera cadastro SAP. Texto livre na Zenvia pode depender da janela de conversa de 24 horas; prefira modelo aprovado/vinculado. O histórico identifica o registro como Envio de Teste.",
      },
    ],
  },
  "/pesquisas": {
    title: "Consultar Pesquisas",
    intro: "Consulte envios, respostas e falhas de pesquisas e campanhas.",
    items: [
      {
        question: "Como encontro um envio?",
        answer:
          "Defina os filtros na seção Parâmetros de Consulta: origem (produção ou teste), tipo de disparo, período, filial e texto de busca. A busca aceita nome/código do cliente, nota fiscal, contato, telefone e vendedor. Clique em Filtrar Pesquisas para carregar o resultado.",
      },
      {
        question: "Como vejo somente as falhas?",
        answer:
          "Depois de aplicar os filtros, selecione a aba Falhas. Abra os detalhes do registro para conferir o motivo e os dados disponíveis antes de tomar uma ação.",
      },
      {
        question: "Como reenviar uma mensagem com falha?",
        answer:
          "Na linha da pesquisa com falha, use Reenviar. O sistema atualiza o telefone consultando o SAP e tenta enviar novamente. Confirme primeiro que o destinatário e o consentimento estão corretos; alguns erros exigem correção no cadastro ou no provedor antes de uma nova tentativa.",
      },
      {
        question: "Como exporto os resultados?",
        answer:
          "Aplique os filtros desejados e clique em Exportar CSV. A exportação considera o conjunto exibido após a filtragem. Trate o arquivo conforme as regras internas de proteção de dados.",
      },
      {
        question: "Como diferencio testes de envios reais?",
        answer:
          "Use o filtro Origem para selecionar Envio de Teste ou Produção. Os registros de teste são identificados na tabela e não devem ser considerados como resultados de clientes.",
      },
    ],
  },
  "/relacionamento": {
    title: "Relacionamento SAP",
    intro:
      "Gerencie campanhas de relacionamento e confira os públicos elegíveis encontrados no SAP.",
    items: [
      {
        question: "O que posso administrar nesta tela?",
        answer:
          "A tela apresenta as frentes de relacionamento disponíveis: reativação de clientes inativos, aniversário de contatos, aniversário de empresas e campanhas pontuais. Os disparos automáticos são criados e controlados em Agendamentos.",
      },
      {
        question: "Como funciona a reativação de clientes?",
        answer:
          "A rotina identifica clientes sem compra pelo número de dias configurado e aplica as regras de elegibilidade e intervalo entre contatos. Acompanhe os resultados no Painel Geral e consulte os envios individuais em Pesquisas.",
      },
      {
        question: "Como funcionam as mensagens de aniversário?",
        answer:
          "A rotina procura as datas disponíveis nos cadastros do SAP para o contato ou para a empresa e envia a mensagem associada ao agendamento ativo. A disponibilidade depende de o campo de data estar preenchido corretamente no SAP.",
      },
      {
        question: "Como funciona uma campanha pontual?",
        answer:
          "A campanha pontual é criada em Agendamentos. Informe os CardCodes SAP dos destinatários, consulte a prévia dos contatos no SAP, revise a lista e confirme a prévia antes de salvar. Isso limita o envio ao público informado.",
      },
      {
        question: "Quem pode receber uma mensagem?",
        answer:
          "A elegibilidade depende das regras da campanha, dos dados disponíveis no SAP, de um telefone válido e do consentimento explícito registrado no campo U_RecebePesquisa. Contatos sem consentimento ou com telefone inválido são excluídos.",
      },
    ],
  },
  "/templates": {
    title: "Modelos de Mensagens",
    intro: "Edite os textos usados nas mensagens de WhatsApp e e-mail.",
    items: [
      {
        question: "Como faço um teste de mensagem?",
        answer:
          "Clique em Disparo de Teste no topo da tela. Escolha a categoria de mensagem, informe o telefone que receberá o teste e selecione o modelo quando essa opção aparecer. Para NPS, escolha o fluxo completo ou uma pergunta específica; preencha os dados de exemplo pedidos e clique em Enviar Teste. Use um número controlado pela equipe.",
      },
      {
        question: "Como testo o fluxo completo de NPS?",
        answer:
          "Na aba NPS, clique em Disparo de Teste, informe o telefone de teste e selecione Fluxo completo. A mensagem inicia a sequência configurada; responda no WhatsApp para validar a interação até o encerramento. O teste fica marcado como envio de teste.",
      },
      {
        question: "Como cadastro ou altero um modelo?",
        answer:
          "Abra a aba da categoria (NPS, Aniversário, Outras Campanhas ou Descadastro). Use Novo Modelo WhatsApp para cadastrar ou o ícone de edição no cartão para alterar. Revise o nome, categoria, texto, variáveis e identificação do modelo da Zenvia, então salve.",
      },
      {
        question: "O que significa ativar um modelo?",
        answer:
          "Somente modelos ativos e compatíveis com a categoria podem ser selecionados em um agendamento. Inative modelos que não devem ser usados em novos envios; isso não apaga o histórico de mensagens já enviadas.",
      },
      {
        question: "Como editar as seis perguntas do NPS?",
        answer:
          "Na aba NPS, use o editor da sequência para revisar Saudação, Perguntas e Encerramento. Salve as alterações e faça um Disparo de Teste para validar o texto e os botões no WhatsApp antes de usar em produção.",
      },
    ],
  },
  "/agendamentos": {
    title: "Manual de Agendamentos",
    intro:
      "Como configurar cada rotina automática, quais informações são buscadas no SAP e por que um destinatário pode ser excluído ou falhar. Os agendamentos enviam somente por WhatsApp.",
    items: [
      {
        question: "A. Antes de agendar: requisitos",
        answer:
          "• SAP e Zenvia precisam estar acessíveis.\n• O modelo deve existir, estar ativo e ser da categoria compatível com o tipo escolhido.\n• O parceiro no SAP precisa ter consentimento afirmativo em U_RecebePesquisa e telefone celular válido.\n• Para aniversário da empresa, o campo personalizado de fundação deve estar definido na operação e existir no SAP.\n• Campanha pontual exige CardCodes SAP válidos e revisão da prévia.\n\nSem estes requisitos, a rotina pode ser criada mas não produzir envios; confira o resumo da execução.",
      },
      {
        question: "B. O que significa cada campo do formulário?",
        image: "schedule-form",
        answer:
          "1) Tipo de Disparo: escolhe a lógica de público e os campos específicos (NPS, reativação, aniversários ou campanha pontual).\n2) Nome: identificação interna mostrada nos cartões e registros; descreva finalidade/frequência.\n3) Período/dias/CardCodes: parâmetro de busca do tipo selecionado. Não representa um texto livre: define que conjunto o SAP será consultado.\n4) Modelo de Mensagem WhatsApp: modelo ativo compatível. Só os modelos da categoria do tipo escolhido aparecem.\n5) Horário de Execução: hora local de Belém em que a rotina fica apta a rodar; permitido de 08:00 a 18:00.\n6) Limite por Execução: máximo de destinatários nessa rodada. Vazio usa limite global; o excedente fica para a próxima rodada.\n7) Salvar: cria a rotina ativada. Depois, confira o cartão e use as ações para pausar/ativar ou editar.",
      },
      {
        question: "C. NPS automático: configurar período e busca no SAP",
        image: "schedule-nps",
        answer:
          "No tipo Pesquisa de Satisfação (NPS), informe o nome e escolha o período de vendas: Ontem, Hoje, Semana ou Mês. Semana pede o dia de segunda a sexta; Mês pede o dia 1–31. Escolha modelo NPS ativo, horário e, se quiser, limite por execução; salve.\n\nNa execução, o sistema consulta SAP Business One > Invoices (notas fiscais de saída) filtrando DocDate pelo intervalo escolhido. Lê número/data, cliente (CardCode/CardName), valor, vendedor, filial, status e linhas. Só inclui nota fechada (DocumentStatus fechado), não cancelada/nem estornada, sem devolução vinculada e classificada como operação efetiva de venda. Portanto, pedido de venda, nota aberta, cancelamento/devolução ou operação não comercial não entra.\n\nPara cada nota consulta BusinessPartners pelo CardCode. Obtém nome e contato, Cellular/Phone1/Phone2, GroupCode/U_Subgrupo e U_RecebePesquisa. Rejeita parceiro ausente, subgrupo bloqueado, consentimento vazio/negativo/desconhecido e celular inválido. Confere no histórico do sistema se a nota já está pendente, enviada, respondida ou enviada por e-mail no ambiente atual. Se estiver, evita duplicidade. Variáveis da mensagem vêm da nota e do parceiro (cliente, número e data da NF, contato/vendedor).",
      },
      {
        question: "D. NPS: o que cada opção de período faz?",
        answer:
          "Ontem consulta DocDate de ontem; Hoje consulta DocDate do dia atual. Semana seleciona um dia útil para disparar usando a semana vigente. Mês seleciona um dia do mês para consulta do mês vigente. O serviço só roda em dia útil, das 08:00 às 18:00 no fuso de Belém; fins de semana e feriados nacionais são ignorados. Cada agenda executa no máximo uma vez por dia. Se o horário passar ou a rotina já executou hoje, ela não dispara de novo naquele dia.",
      },
      {
        question: "E. Reativação / tempo sem comprar: configuração e critérios",
        image: "schedule-winback",
        answer:
          "Escolha Reativação de clientes inativos e informe ‘Considerar cliente inativo sem compra há (dias)’ (30 a 730 dias; exemplo 120). Esse é o tempo mínimo desde a última compra. Selecione modelo ativo de reativação e horário.\n\nO sistema consulta parceiros cliente em BusinessPartners e notas fiscais Invoices dos últimos cinco anos. Agrupa notas fechadas e válidas por CardCode para calcular data da última compra e quantidade histórica. Só entra quem ultrapassou o limite de dias, tem o mínimo de compras históricas configurado e não recebeu reativação dentro do intervalo de carência global. Depois aplica os filtros de subgrupo, consentimento e telefone.\n\nNão confundir com ‘dias desde o cadastro’ ou dias desde a última mensagem: a inatividade é calculada pela última nota de venda válida no SAP; a carência usa os disparos anteriores registrados pelo sistema.",
      },
      {
        question: "F. Aniversário do contato: origem e regra SAP",
        image: "schedule-birthday",
        answer:
          "Escolha Aniversário do contato. A rotina lista BusinessPartners do tipo cliente e examina os contatos relacionados em ContactEmployees. Compara dia/mês das datas de nascimento disponíveis: DateOfBirth, BirthDate, U_DataNasc, U_DataNascimento ou U_U_DataNascimento. Se não achar uma data reconhecida/preenchida, não identifica o aniversário.\n\nPara mensagens atrasadas por fim de semana/feriado, pode processar os aniversários desses dias no próximo dia útil. 29 de fevereiro é considerado em 28 de fevereiro quando o ano não é bissexto. O destinatário usa o nome do contato; sem nome, usa contato principal ou nome da empresa. Ainda exige consentimento explícito, telefone válido e não pertencer a subgrupo bloqueado.",
      },
      {
        question: "G. Aniversário da empresa: origem e erro de campo",
        image: "schedule-birthday",
        answer:
          "Escolha Aniversário da empresa. A rotina lista parceiros cliente no BusinessPartners e compara o dia/mês do campo personalizado que guarda a fundação da empresa. Esse campo é um UDF SAP com nome técnico iniciado em U_; o formulário de agendamento não pergunta qual campo é.\n\nSe a operação não tiver o campo configurado, a execução registra erro de configuração. Se o nome estiver errado ou o SAP não reconhecer o campo, a consulta pode falhar e interromper a rotina. Confirme com o responsável SAP o nome técnico exato e se os valores estão preenchidos. Também se aplicam consentimento, celular válido, subgrupo bloqueado e recuperação de aniversários em dias não úteis.",
      },
      {
        question: "H. Campanha pontual: CardCodes e prévia",
        image: "schedule-oneoff",
        answer:
          "Escolha Campanha pontual. No campo Clientes, cole CardCodes (códigos de parceiro SAP), separados por espaço, vírgula ou quebra de linha; não use número de nota nem nome do cliente. Clique Prévia no SAP. A prévia não envia: consulta parceiros cliente e separa encontrados, não encontrados, sem consentimento, telefone inválido e subgrupo bloqueado.\n\nRevise a lista final e os totais; marque a confirmação e então selecione modelo de campanha ativo, horário e salve. Alterar os códigos invalida a prévia e exige consultá-la novamente. No disparo, os contatos são validados de novo.",
      },
      {
        question: "I. Limite por execução, pausa e duplicidade",
        answer:
          "Limite por execução determina quantos elegíveis processar por rodada; os restantes aguardam rodada posterior. Sem limite próprio, vale o limite global da operação. Pausar no cartão impede novas execuções; reativar volta a permitir. Também pode haver pausa global dos automáticos ou reativação desativada para todos.\n\nO serviço reserva a agenda enquanto trabalha para duas instâncias não enviarem juntas. NPS verifica nota fiscal + ambiente; relacionamento verifica agenda + CardCode + data + ambiente. Uma agenda já executada hoje não repete, mesmo se você alterar o horário depois.",
      },
      {
        question: "J. Erros, exclusões e como diagnosticar",
        answer:
          "ERRO DA ROTINA (pode interromper a execução): SAP fora do ar/erro HTTP; campo UDF de fundação não configurado ou inválido; consulta além do limite seguro de registros; falha ao carregar regras; modelo ausente, inativo ou incompatível. Erros de consulta não devem ser tratados como público vazio: confira o status/resumo.\n\nEXCLUSÃO DE UM CONTATO (a rotina pode continuar com os demais): CardCode não encontrado; subgrupo bloqueado; U_RecebePesquisa não afirmativo; celular ausente/inválido; nota já processada; cliente ainda não atingiu dias/minimum de compras; ou está na carência de reativação.\n\nFALHA DE ENVIO: Zenvia recusou, template não aprovado/vinculado quando exigido, ou erro de rede/provedor. Veja resumo no cartão e Consultar Pesquisas. ‘Excluído’ significa que não tentou enviar; ‘Falha’ significa que tentou e o envio não foi confirmado.",
      },
      {
        question: "K. Como confirmar que a rotina executou?",
        answer:
          "Confira no cartão o último status e o resumo: Elegíveis (passaram nos critérios), Enviados (confirmados), Falhas (tentativas sem sucesso), Já enviados (duplicidade evitada), excluídos por consentimento/telefone/subgrupo/ausência no SAP e Restantes por limite. Para detalhe por pessoa/nota, abra Consultar Pesquisas, filtre o tipo e o período. Se não houver execução, confira horário, dia útil/feriado, ativação e pausas.",
      },
    ],
  },
  "/usuarios": {
    title: "Usuários",
    intro: "Gerencie quem pode acessar o sistema e quais permissões cada pessoa possui.",
    items: [
      {
        question: "Como cadastro uma pessoa?",
        answer:
          "Clique em adicionar usuário, informe os dados solicitados e defina o perfil de acesso adequado. Revise o e-mail antes de salvar, pois ele identifica a conta.",
      },
      {
        question: "Qual perfil devo escolher?",
        answer:
          "Use o perfil de operador para quem precisa executar atividades do dia a dia. O perfil de supervisor/administrador permite gerenciar usuários e recursos administrativos; conceda-o apenas quando necessário.",
      },
      {
        question: "Como altero ou removo acesso?",
        answer:
          "Localize a pessoa na lista e use as ações do cadastro para editar os dados, o perfil ou o status de acesso. Confirme a identidade do usuário antes de alterar permissões.",
      },
      {
        question: "Por que alguém não consegue entrar?",
        answer:
          "Confira se o e-mail informado está correto, se a conta está aprovada/ativa e se a pessoa concluiu a troca de senha solicitada no primeiro acesso. Se persistir, peça ao responsável pelo sistema para revisar o cadastro.",
      },
    ],
  },
};

const DEFAULT_HELP = {
  title: "Ajuda do sistema",
  intro: "Escolha uma pergunta ou busque por um assunto.",
  items: [
    {
      question: "Como encontro uma função?",
      answer:
        "Use o menu lateral para abrir Painel Geral, Pesquisas, Relacionamento, Agendamentos e as demais áreas disponíveis para seu perfil.",
    },
    {
      question: "Preciso de mais ajuda",
      answer:
        "Entre em contato com o responsável pelo sistema e informe a tela em que estava e o que tentou fazer. Não envie senhas ou tokens.",
    },
  ],
};

export function ContextualHelp() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pageHelp = HELP[pathname] ?? DEFAULT_HELP;
  const filteredItems = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("pt-BR");
    if (!term) return pageHelp.items;
    return pageHelp.items.filter((item) =>
      `${item.question} ${item.answer}`.toLocaleLowerCase("pt-BR").includes(term),
    );
  }, [pageHelp, query]);

  if (pathname === "/configuracoes") return null;

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="gap-2 text-white/90 hover:text-white hover:bg-white/15 focus-visible:ring-white/80"
        onClick={() => {
          setQuery("");
          setOpen(true);
        }}
        aria-label="Abrir ajuda desta tela"
      >
        <LifeBuoy className="size-4" />
        <span className="hidden sm:inline">Ajuda</span>
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-2xl">
          <SheetHeader className="border-b px-6 py-5 pr-12">
            <div className="mb-1 flex items-center gap-2 text-primary">
              <BookOpen className="size-5" />
              <span className="text-xs font-semibold uppercase tracking-wide">
                Central de ajuda
              </span>
            </div>
            <SheetTitle>{pageHelp.title}</SheetTitle>
            <SheetDescription>{pageHelp.intro}</SheetDescription>
          </SheetHeader>
          <div className="border-b px-6 py-4">
            <label htmlFor="contextual-help-search" className="sr-only">
              Buscar nas dúvidas
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="contextual-help-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Buscar nesta ajuda..."
                className="pl-9"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-6 py-2">
            {filteredItems.length ? (
              <div className="divide-y">
                {filteredItems.map((item) => (
                  <details key={item.question} className="group py-4">
                    <summary className="cursor-pointer list-none pr-6 text-sm font-medium leading-6 marker:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {item.question}
                      <span className="float-right text-muted-foreground transition-transform group-open:rotate-180">
                        ⌄
                      </span>
                    </summary>
                    <p className="mt-2 whitespace-pre-line text-sm leading-6 text-muted-foreground">
                      {item.answer}
                    </p>
                    {item.image && <HelpIllustration type={item.image} />}
                  </details>
                ))}
              </div>
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Nenhuma resposta encontrada nesta tela.
              </p>
            )}
          </div>
          <div className="border-t bg-muted/30 px-6 py-4 text-xs leading-5 text-muted-foreground">
            Precisa de mais ajuda? Fale com o responsável pelo sistema e informe esta tela.
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
