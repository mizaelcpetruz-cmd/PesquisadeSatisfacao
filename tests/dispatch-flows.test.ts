import test, { describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Configure test environment variables before importing server modules
process.env.SAP_SL_URL = "https://sap-mock.local/b1s/v2";
process.env.SAP_SL_COMPANY_DB = "SBO_MOCK_PRD";
process.env.SAP_SL_USERNAME = "manager";
process.env.SAP_SL_PASSWORD = "mock-password";
process.env.ZENVIA_API_TOKEN = "mock-zenvia-token";
process.env.ZENVIA_FROM = "5591999990000";
process.env.CRON_SECRET = "cron-secret-with-at-least-32-random-characters-012345";
process.env.SURVEY_TOKEN_SECRET = "survey-token-secret-with-at-least-32-chars-012345";
process.env.APP_URL = "https://nps.example.com";
process.env.VITE_SUPABASE_URL = "https://mock.supabase.co";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "mock-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role-key";
process.env.SMTP_HOST = "smtp.example.com";
process.env.SMTP_PORT = "587";
process.env.SMTP_USER = "pesquisa@example.com";
process.env.SMTP_PASS = "mock-smtp-password";
process.env.SMTP_FROM = "pesquisa@example.com";

import {
  mockSupabase,
  zenviaState,
  emailState,
} from "./mocks/test-env";

import {
  clearBpContactCache,
  getCustomerPurchaseSummaries,
  hasExplicitSurveyConsent,
} from "@/integrations/sap/sap-client.server";
import type { ContactInfo, InvoiceListItem } from "@/integrations/sap/sap.types";
import { ConnectionCheckService } from "@/server/services/connection-check.service";
import { SurveyProcessorService } from "@/server/services/survey-processor.service";
import { RelationshipProcessorService } from "@/server/services/relationship-processor.service";
import { SurveyRetryService } from "@/server/services/survey-retry.service";
import { handleCampaignClickRequest } from "@/routes/api/public/campanha/acesso";
import { generateSurveyToken } from "@/core/security/survey-token";
import { Route as ZenviaWebhookRoute } from "@/routes/api/public/zenvia/webhook";

/**
 * Configurable SAP Service Layer HTTP mock intercepting `globalThis.fetch`
 * so the real `sap-client.server.ts` functions execute over simulated OData responses.
 */
const sapMock = {
  available: true,
  supportApplyAggregation: false,
  simulateTruncatedInvoices: false,
  partners: new Map<string, ContactInfo>(),
  invoices: [] as InvoiceListItem[],
  requestedUrls: [] as string[],

  reset() {
    this.available = true;
    this.supportApplyAggregation = false;
    this.simulateTruncatedInvoices = false;
    this.partners.clear();
    this.invoices = [];
    this.requestedUrls = [];
    clearBpContactCache();
  },
};

globalThis.fetch = async (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  sapMock.requestedUrls.push(urlStr);

  if (!sapMock.available) {
    return new Response("SAP Service Layer Unavailable", { status: 503 });
  }

  const parsed = new URL(urlStr);
  const pathname = parsed.pathname.replace(/^\/b1s\/v2/, "");

  if (pathname === "/Login") {
    return new Response(JSON.stringify({ SessionId: "mock-b1-session" }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "set-cookie": "B1SESSION=mock-b1-session; Path=/b1s/v2",
      },
    });
  }

  if (pathname === "/SalesPersons") {
    return new Response(
      JSON.stringify({
        value: [{ SalesEmployeeCode: 1, SalesEmployeeName: "Vendedor Petruz" }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  if (pathname === "/CreditNotes") {
    return new Response(JSON.stringify({ value: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (pathname.startsWith("/BusinessPartners(")) {
    const match = pathname.match(/^\/BusinessPartners\('([^']+)'\)/);
    const cardCode = match ? decodeURIComponent(match[1]) : "";
    const bp = sapMock.partners.get(cardCode);
    if (!bp) {
      return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
    }
    return new Response(
      JSON.stringify({
        ...bp,
        U_U_RecebePesquisa: bp.U_RecebePesquisa,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  if (pathname === "/BusinessPartners") {
    const list = Array.from(sapMock.partners.values()).map((bp) => ({
      ...bp,
      U_U_RecebePesquisa: bp.U_RecebePesquisa,
    }));
    return new Response(JSON.stringify({ value: list }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (pathname === "/Invoices") {
    const applyParam = parsed.searchParams.get("$apply");
    if (applyParam) {
      if (!sapMock.supportApplyAggregation) {
        return new Response("OData $apply not supported in this SAP SL", { status: 400 });
      }
      const byClient = new Map<string, { lastDate: string; count: number }>();
      for (const inv of sapMock.invoices) {
        const cur = byClient.get(inv.CardCode);
        const d = inv.DocDate.slice(0, 10);
        if (!cur) {
          byClient.set(inv.CardCode, { lastDate: d, count: 1 });
        } else {
          cur.count += 1;
          if (d > cur.lastDate) cur.lastDate = d;
        }
      }
      const value = Array.from(byClient.entries()).map(([CardCode, info]) => ({
        CardCode,
        LastDocDate: info.lastDate,
        OrderCount: info.count,
      }));
      return new Response(JSON.stringify({ value }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (sapMock.simulateTruncatedInvoices) {
      return new Response(
        JSON.stringify({
          value: sapMock.invoices,
          "odata.nextLink": "/b1s/v2/Invoices?$skip=500",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ value: sapMock.invoices }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response("Not Found", { status: 404 });
};

beforeEach(() => {
  mockSupabase.reset();
  zenviaState.reset();
  emailState.reset();
  sapMock.reset();
});

describe("Item 1 — Verificação diária de conexões e alerta por transição de estado", () => {
  test("duas chamadas seguidas do cron com o SAP indisponível geram um único e-mail e um único log de erro", async () => {
    sapMock.available = false;
    const now1 = new Date("2026-11-30T12:00:00.000Z");
    const now2 = new Date("2026-11-30T12:01:00.000Z");

    const res1 = await ConnectionCheckService.checkAllConnections({ now: now1 });
    assert.equal(res1.sap.ok, false);
    assert.equal(res1.skipped, false);
    assert.equal(res1.alertSent, true);
    assert.equal(emailState.sentEmails.length, 1);

    const connLogsAfter1 = mockSupabase.tables.system_logs.filter(
      (l) => l.category === "connection_check",
    );
    assert.equal(connLogsAfter1.length, 1);

    // Segunda chamada no mesmo dia: ignorada por já ter rodado hoje
    const res2 = await ConnectionCheckService.checkAllConnections({ now: now2 });
    assert.equal(res2.skipped, true);
    assert.equal(emailState.sentEmails.length, 1);

    // Mesmo no dia seguinte com SAP ainda fora do ar (sem transição de estado), não reenvia alerta repetido
    const nextDay = new Date("2026-12-01T12:00:00.000Z");
    const res3 = await ConnectionCheckService.checkAllConnections({ now: nextDay });
    assert.equal(res3.skipped, false);
    assert.equal(res3.alertSent, false);
    assert.equal(emailState.sentEmails.length, 1);

    // Quando o SAP volta ao normal, envia 1 e-mail de normalização
    sapMock.available = true;
    const day3 = new Date("2026-12-02T12:00:00.000Z");
    const res4 = await ConnectionCheckService.checkAllConnections({ now: day3 });
    assert.equal(res4.recoverySent, true);
    assert.equal(emailState.sentEmails.length, 2);
  });
});

describe("Consentimento, Deduplicação, Histórico Renderizado (Item 9) e Resumo com Exclusões (Item 7)", () => {
  test("bloqueia envio sem consentimento explícito, contabiliza motivos de exclusão e grava mensagem final renderizada", async () => {
    assert.equal(hasExplicitSurveyConsent(null).allowed, false);
    assert.equal(hasExplicitSurveyConsent("").allowed, false);
    assert.equal(hasExplicitSurveyConsent("0").allowed, false);
    assert.equal(hasExplicitSurveyConsent("1").allowed, true);

    mockSupabase.tables.app_settings[0].blocked_subgroups = ["100:BLOQUEADO"];

    mockSupabase.tables.message_templates.push({
      id: "tpl-nps-1",
      name: "NPS Pós-Venda",
      type: "inicial",
      body: "Olá {{nome}}, agradecemos a compra na {{cliente}} referente à NF {{numero_nf}}!",
      zenvia_template_id: "zenvia-approved-nps",
    });

    mockSupabase.tables.schedules.push({
      id: "sch-nps-1",
      name: "Agenda NPS Diária",
      period: "day",
      template_id: "tpl-nps-1",
      run_time: "09:00",
      enabled: true,
      last_run_at: null,
      locked_until: null,
      locked_by: null,
    });

    // 4 clientes no SAP: 1 válido, 1 sem consentimento (null), 1 sem celular, 1 em subgrupo bloqueado
    sapMock.partners.set("C001", {
      CardCode: "C001",
      CardName: "Empresa Alfa",
      ContactPerson: "Maria",
      Cellular: "91988887777",
      GroupCode: 100,
      U_Subgrupo: "VAREJO",
      U_RecebePesquisa: "1",
    });
    sapMock.partners.set("C002", {
      CardCode: "C002",
      CardName: "Empresa Sem Consentimento",
      ContactPerson: "João",
      Cellular: "91988886666",
      GroupCode: 100,
      U_Subgrupo: "VAREJO",
      U_RecebePesquisa: null,
    });
    sapMock.partners.set("C003", {
      CardCode: "C003",
      CardName: "Empresa Sem Telefone",
      ContactPerson: "Pedro",
      Cellular: "",
      GroupCode: 100,
      U_Subgrupo: "VAREJO",
      U_RecebePesquisa: "1",
    });
    sapMock.partners.set("C004", {
      CardCode: "C004",
      CardName: "Empresa Subgrupo Bloqueado",
      ContactPerson: "Ana",
      Cellular: "91988885555",
      GroupCode: 100,
      U_Subgrupo: "BLOQUEADO",
      U_RecebePesquisa: "1",
    });

    // 5 Notas Fiscais (incluindo C999 que não existe no SAP)
    sapMock.invoices = [
      {
        DocEntry: 101,
        DocNum: 5001,
        DocDate: "2026-11-30",
        CardCode: "C001",
        CardName: "Empresa Alfa",
        DocTotal: 250,
        DocumentStatus: "bost_Close",
        Cancelled: "tNO",
        CancelStatus: "csNo",
      },
      {
        DocEntry: 102,
        DocNum: 5002,
        DocDate: "2026-11-30",
        CardCode: "C002",
        CardName: "Empresa Sem Consentimento",
        DocTotal: 300,
        DocumentStatus: "bost_Close",
        Cancelled: "tNO",
        CancelStatus: "csNo",
      },
      {
        DocEntry: 103,
        DocNum: 5003,
        DocDate: "2026-11-30",
        CardCode: "C003",
        CardName: "Empresa Sem Telefone",
        DocTotal: 150,
        DocumentStatus: "bost_Close",
        Cancelled: "tNO",
        CancelStatus: "csNo",
      },
      {
        DocEntry: 104,
        DocNum: 5004,
        DocDate: "2026-11-30",
        CardCode: "C004",
        CardName: "Empresa Subgrupo Bloqueado",
        DocTotal: 400,
        DocumentStatus: "bost_Close",
        Cancelled: "tNO",
        CancelStatus: "csNo",
      },
      {
        DocEntry: 105,
        DocNum: 5005,
        DocDate: "2026-11-30",
        CardCode: "C999",
        CardName: "Empresa Inexistente",
        DocTotal: 100,
        DocumentStatus: "bost_Close",
        Cancelled: "tNO",
        CancelStatus: "csNo",
      },
    ];

    const mondayMorning = new Date("2026-11-30T13:00:00.000Z"); // 10:00 America/Belem
    const summaries = await SurveyProcessorService.processSchedules(
      "production",
      ["100:BLOQUEADO"],
      3,
      "https://nps.example.com",
      "10:00",
      { now: mondayMorning },
    );

    assert.equal(summaries.length, 1);
    const s = summaries[0];
    assert.equal(s.eligible, 1);
    assert.equal(s.sent, 1);
    assert.equal(s.failed, 0);
    assert.equal(s.excluded.noConsent, 1);
    assert.equal(s.excluded.invalidPhone, 1);
    assert.equal(s.excluded.blockedSubgroup, 1);
    assert.equal(s.excluded.notFoundInSap, 1);

    // Item 9: Verifica que rendered_message foi gravado com as variáveis preenchidas mesmo usando zenvia_template_id
    assert.equal(mockSupabase.tables.surveys.length, 1);
    assert.equal(
      mockSupabase.tables.surveys[0].rendered_message,
      "Olá Maria, agradecemos a compra na Empresa Alfa referente à NF 5001!",
    );
  });
});

describe("Item 2 — Execuções sobrepostas do cron e expiração de reserva abandonada", () => {
  test("duas chamadas simultâneas do cron processam cada agenda uma única vez, e uma reserva abandonada é liberada após o prazo", async () => {
    mockSupabase.tables.message_templates.push({
      id: "tpl-camp-1",
      name: "[PONTUAL] Campanha",
      type: "pontual",
      body: "Olá {{nome}} da {{cliente}}, confira as novidades!",
      zenvia_template_id: null,
    });

    sapMock.partners.set("C010", {
      CardCode: "C010",
      CardName: "Cliente Dez",
      ContactPerson: "Carlos",
      Cellular: "91988881010",
      U_RecebePesquisa: "1",
    });

    mockSupabase.tables.schedules.push({
      id: "sch-concurrent-1",
      name: "[PONTUAL] Campanha Concorrente",
      period: "rel:one_off",
      template_id: "tpl-camp-1",
      audience_card_codes: ["C010"],
      run_time: "09:00",
      enabled: true,
      last_run_at: null,
      locked_until: null,
      locked_by: null,
    });

    zenviaState.sendDelayMs = 25;
    const now = new Date("2026-11-30T13:00:00.000Z");

    // Duas chamadas simultâneas do cron
    const [runA, runB] = await Promise.all([
      SurveyProcessorService.processSchedules(
        "production",
        [],
        3,
        "https://nps.example.com",
        "10:00",
        { now, workerId: "worker-A" },
      ),
      SurveyProcessorService.processSchedules(
        "production",
        [],
        3,
        "https://nps.example.com",
        "10:00",
        { now, workerId: "worker-B" },
      ),
    ]);

    assert.equal(runA.length + runB.length, 1, "Apenas uma das duas chamadas paralelas pode processar a agenda");
    assert.equal(zenviaState.sentCalls.length, 1, "Apenas 1 mensagem deve ser enviada na Zenvia");

    // Simula uma agenda com reserva abandonada (locked_until no passado)
    mockSupabase.tables.schedules.push({
      id: "sch-abandoned-1",
      name: "[PONTUAL] Campanha Abandonada",
      period: "rel:one_off",
      template_id: "tpl-camp-1",
      audience_card_codes: ["C010"],
      run_time: "09:00",
      enabled: true,
      last_run_at: null,
      locked_until: "2026-11-30T12:40:00.000Z", // Expirou 20 min antes de `now` (13:00Z)
      locked_by: "crashed-worker",
    });

    const afterExpiryRun = await SurveyProcessorService.processSchedules(
      "production",
      [],
      3,
      "https://nps.example.com",
      "10:00",
      { now, workerId: "worker-C" },
    );

    assert.equal(afterExpiryRun.length, 1);
    assert.equal(afterExpiryRun[0].scheduleId, "sch-abandoned-1");
    assert.equal(afterExpiryRun[0].sent, 1);
  });
});

describe("Item 3 — Aniversários em dias não úteis e 29 de fevereiro em anos não bissextos", () => {
  test("aniversário de sábado é enviado na segunda-feira uma única vez, e 29/02 é enviado em 28/02 em ano não bissexto", async () => {
    mockSupabase.tables.message_templates.push({
      id: "tpl-bday-1",
      name: "[ANIVERSÁRIO CLIENTE] Parabéns",
      type: "aniversario_cliente",
      body: "Feliz aniversário, {{nome}} ({{cliente}})!",
      zenvia_template_id: null,
    });

    // Agenda rodou pela última vez na sexta-feira 2026-11-27
    mockSupabase.tables.schedules.push({
      id: "sch-bday-1",
      name: "[ANIVERSÁRIO CLIENTE] Diário",
      period: "rel:customer_birthday",
      template_id: "tpl-bday-1",
      run_time: "09:00",
      enabled: true,
      last_run_at: "2026-11-27T12:00:00.000Z",
      locked_until: null,
      locked_by: null,
    });

    // Cliente faz aniversário no sábado 28/11
    sapMock.partners.set("C_SABADO", {
      CardCode: "C_SABADO",
      CardName: "Mercado Sábado",
      Cellular: "91988882811",
      U_RecebePesquisa: "1",
      ContactEmployees: [
        {
          Name: "Luciana",
          DateOfBirth: "1990-11-28",
        },
      ],
    });

    // Segunda-feira 2026-11-30 às 10:00 (13:00Z)
    const monday = new Date("2026-11-30T13:00:00.000Z");
    const run1 = await SurveyProcessorService.processSchedules(
      "production",
      [],
      3,
      "https://nps.example.com",
      "10:00",
      { now: monday },
    );

    assert.equal(run1.length, 1);
    assert.equal(run1[0].sent, 1);
    assert.ok(
      run1[0].phoneSourceNote?.includes("pickPhone(bp)"),
      "Resumo deve registrar que o telefone utilizado é o do parceiro (pickPhone(bp))",
    );
    assert.equal(zenviaState.sentCalls.length, 1);
    assert.equal(
      zenviaState.sentCalls[0].text,
      "Feliz aniversário, Luciana (Mercado Sábado)!",
    );
    assert.equal(mockSupabase.tables.surveys[0].dispatch_date, "2026-11-28");

    // Se a rotina for chamada novamente para o mesmo período, a deduplicação impede novo envio
    const directRepeat = await RelationshipProcessorService.processSchedule(
      {
        id: "sch-bday-1",
        name: "[ANIVERSÁRIO CLIENTE] Diário",
        period: "rel:customer_birthday",
        last_run_at: "2026-11-27T12:00:00.000Z",
        message_templates: mockSupabase.tables.message_templates[0] as any,
      },
      "production",
      "https://nps.example.com",
      { now: monday },
    );

    assert.equal(directRepeat.sent, 0);
    assert.equal(directRepeat.alreadySent, 1);
    assert.equal(zenviaState.sentCalls.length, 1);

    // Teste de 29 de fevereiro em ano não bissexto (2026):
    // 2026-02-28 é sábado, então na segunda-feira 2026-03-02 deve contemplar 2026-02-28 e enviar para quem nasceu em 1992-02-29!
    sapMock.partners.clear();
    sapMock.partners.set("C_BISSEXTO", {
      CardCode: "C_BISSEXTO",
      CardName: "Cliente Bissexto",
      Cellular: "91988882902",
      U_RecebePesquisa: "1",
      ContactEmployees: [
        {
          Name: "Rafael",
          DateOfBirth: "1992-02-29",
        },
      ],
    });

    const marchMonday = new Date("2026-03-02T13:00:00.000Z");
    const leapSummary = await RelationshipProcessorService.processSchedule(
      {
        id: "sch-bday-1",
        name: "[ANIVERSÁRIO CLIENTE] Diário",
        period: "rel:customer_birthday",
        last_run_at: "2026-02-27T12:00:00.000Z",
        message_templates: mockSupabase.tables.message_templates[0] as any,
      },
      "production",
      "https://nps.example.com",
      { now: marchMonday },
    );

    assert.equal(leapSummary.sent, 1);
  });
});

describe("Item 4 — Reenvio por categoria com janela de validade e variáveis originais", () => {
  test("aniversário com falha não é reenviado no dia seguinte, enquanto NPS com falha continua sendo reenviado normalmente", async () => {
    mockSupabase.tables.message_templates.push(
      {
        id: "tpl-bday-retry",
        name: "[ANIVERSÁRIO CLIENTE] Parabéns",
        type: "aniversario_cliente",
        body: "Parabéns {{nome}} da {{cliente}}!",
        zenvia_template_id: null,
      },
      {
        id: "tpl-nps-retry",
        name: "NPS Inicial",
        type: "inicial",
        body: "Olá {{nome}}, avalie a NF {{numero_nf}} da {{cliente}}!",
        zenvia_template_id: null,
      },
    );

    sapMock.partners.set("C_BDAY_FAIL", {
      CardCode: "C_BDAY_FAIL",
      CardName: "Aniversariante Ontem",
      ContactPerson: "Paula",
      Cellular: "91988881111",
      U_RecebePesquisa: "1",
    });

    sapMock.partners.set("C_NPS_FAIL", {
      CardCode: "C_NPS_FAIL",
      CardName: "Cliente NPS Ontem",
      ContactPerson: "Marcos",
      Cellular: "91988882222",
      U_RecebePesquisa: "1",
    });

    // Ambos falharam ontem (2026-11-29 às 14:00Z, mais de 24h atrás)
    mockSupabase.tables.surveys.push(
      {
        id: "survey-bday-failed",
        card_code: "C_BDAY_FAIL",
        card_name: "Aniversariante Ontem",
        contact_name: "Paula",
        phone: "+5591988881111",
        template_id: "tpl-bday-retry",
        dispatch_category: "birthday",
        dispatch_date: "2026-11-29",
        status: "failed",
        environment: "production",
        retry_count: 1,
        created_at: "2026-11-29T14:00:00.000Z",
        updated_at: "2026-11-29T14:00:00.000Z",
        error_message: "Timeout Zenvia",
      },
      {
        id: "survey-nps-failed",
        sap_doc_entry: 7001,
        sap_doc_num: 88001,
        card_code: "C_NPS_FAIL",
        card_name: "Cliente NPS Ontem",
        contact_name: "Marcos",
        phone: "+5591988882222",
        invoice_date: "2026-11-29",
        template_id: "tpl-nps-retry",
        dispatch_category: "nps",
        status: "failed",
        environment: "production",
        retry_count: 1,
        created_at: "2026-11-29T14:00:00.000Z",
        updated_at: "2026-11-29T14:00:00.000Z",
        error_message: "Timeout Zenvia",
      },
    );

    const todayMonday = new Date("2026-11-30T15:00:00.000Z"); // 12:00 America/Belem (25h depois)
    const retryRes = await SurveyRetryService.retryFailedSurveys("production", 24, 3, {
      now: todayMonday,
    });

    assert.equal(retryRes.expired, 1, "Aniversário do dia anterior deve ser encerrado por expiração");
    assert.equal(retryRes.sent, 1, "NPS com falha deve ser reenviado normalmente");
    assert.equal(zenviaState.sentCalls.length, 1);
    assert.equal(
      zenviaState.sentCalls[0].text,
      "Olá Marcos, avalie a NF 88001 da Cliente NPS Ontem!",
    );

    const bdayRow = mockSupabase.tables.surveys.find((s) => s.id === "survey-bday-failed")!;
    assert.equal(bdayRow.status, "failed");
    assert.equal(bdayRow.retry_count, 3, "Deve igualar maxRetryAttempts para não tentar novamente");
    assert.ok(bdayRow.error_message?.includes("janela de validade de aniversário expirada"));

    const npsRow = mockSupabase.tables.surveys.find((s) => s.id === "survey-nps-failed")!;
    assert.equal(npsRow.status, "sent");
    assert.equal(npsRow.retry_count, 2);
  });
});

describe("Item 5 — Reativação com volume real sem DocumentLines e bloqueio de resultado incompleto", () => {
  test("calcula elegibilidade sem requisitar DocumentLines e aborta envio se o resultado do SAP vier truncado", async () => {
    mockSupabase.tables.message_templates.push({
      id: "tpl-winback-1",
      name: "[REATIVAÇÃO 120d] Sentimos sua falta",
      type: "reativacao",
      body: "Olá {{nome}}, sua última compra na {{cliente}} foi em {{data}}!",
      zenvia_template_id: null,
    });

    sapMock.partners.set("C_INATIVO", {
      CardCode: "C_INATIVO",
      CardName: "Distribuidora Inativa",
      ContactPerson: "Roberto",
      Cellular: "91988883333",
      U_RecebePesquisa: "1",
    });

    sapMock.invoices = [
      {
        DocEntry: 501,
        DocNum: 9001,
        DocDate: "2026-05-10",
        CardCode: "C_INATIVO",
        CardName: "Distribuidora Inativa",
        DocTotal: 1500,
        DocumentStatus: "bost_Close",
        Cancelled: "tNO",
        CancelStatus: "csNo",
      },
    ];

    const summaryMap = await getCustomerPurchaseSummaries({
      from: "2021-01-01",
      to: "2026-11-30",
    });

    assert.deepEqual(summaryMap.get("C_INATIVO"), {
      date: "2026-05-10",
      orders: 1,
    });

    // Confirma que nenhuma chamada a /Invoices solicitou DocumentLines
    const invoiceRequests = sapMock.requestedUrls.filter((u) => u.includes("/Invoices"));
    assert.ok(invoiceRequests.length > 0);
    for (const reqUrl of invoiceRequests) {
      assert.equal(
        reqUrl.includes("DocumentLines"),
        false,
        `A URL ${reqUrl} NÃO pode solicitar DocumentLines na rotina de reativação`,
      );
    }

    // Simula resultado truncado (excedendo maxRecords com odata.nextLink presente)
    sapMock.simulateTruncatedInvoices = true;
    await assert.rejects(
      () =>
        getCustomerPurchaseSummaries({
          from: "2021-01-01",
          to: "2026-11-30",
          maxRecords: 0,
        }),
      /resultado incompleto bloqueado/,
    );
  });
});

describe("Item 6 & Item 8 — Limite de envios por execução, pausa geral e prévia de campanha", () => {
  test("com limite 50 e 120 elegíveis, envia 50 e registra 70 restantes; com a pausa ligada, nada é enviado", async () => {
    mockSupabase.tables.message_templates.push({
      id: "tpl-camp-cap",
      name: "[PONTUAL] Campanha Lote",
      type: "pontual",
      body: "Olá {{nome}} ({{cliente}})!",
      zenvia_template_id: null,
    });

    const allCodes: string[] = [];
    for (let i = 1; i <= 120; i++) {
      const code = `C${String(i).padStart(4, "0")}`;
      allCodes.push(code);
      sapMock.partners.set(code, {
        CardCode: code,
        CardName: `Cliente ${code}`,
        ContactPerson: `Contato ${i}`,
        Cellular: `9199${String(1000000 + i).slice(0, 7)}`,
        U_RecebePesquisa: "1",
      });
    }

    // Item 8: Prévia da campanha pontual identifica CardCodes inexistentes antes de qualquer envio
    const preview = await RelationshipProcessorService.previewOneOffCampaign([
      ...allCodes.slice(0, 3),
      "C_NAO_EXISTE",
    ]);
    assert.equal(preview.uniqueInformedCount, 4);
    assert.equal(preview.foundCount, 3);
    assert.deepEqual(preview.notFoundCodes, ["C_NAO_EXISTE"]);
    assert.equal(preview.finalRecipientsCount, 3);
    assert.equal(zenviaState.sentCalls.length, 0, "A prévia não pode enviar nenhuma mensagem");

    // Com a pausa geral ligada, nada é enviado
    mockSupabase.tables.app_settings[0].auto_dispatch_paused = true;
    mockSupabase.tables.schedules.push({
      id: "sch-cap-50",
      name: "[PONTUAL] Lote 120",
      period: "rel:one_off",
      template_id: "tpl-camp-cap",
      audience_card_codes: allCodes,
      max_dispatches_per_run: 50,
      run_time: "09:00",
      enabled: true,
      last_run_at: null,
      locked_until: null,
      locked_by: null,
    });

    const now = new Date("2026-11-30T13:00:00.000Z");
    const pausedRun = await SurveyProcessorService.processSchedules(
      "production",
      [],
      3,
      "https://nps.example.com",
      "10:00",
      { now },
    );
    assert.equal(pausedRun.length, 0);
    assert.equal(zenviaState.sentCalls.length, 0);

    // Desliga a pausa geral: com limite 50 e 120 elegíveis, envia 50 e registra 70 restantes
    mockSupabase.tables.app_settings[0].auto_dispatch_paused = false;
    const activeRun = await SurveyProcessorService.processSchedules(
      "production",
      [],
      3,
      "https://nps.example.com",
      "10:00",
      { now },
    );

    assert.equal(activeRun.length, 1);
    assert.equal(activeRun[0].eligible, 120);
    assert.equal(activeRun[0].sent, 50);
    assert.equal(activeRun[0].remainingByLimit, 70);
    assert.equal(zenviaState.sentCalls.length, 50);
  });
});

describe("Item 11 — Eventos de clique em estrutura própria (campaign_click_events)", () => {
  test("dois acessos simultâneos geram dois eventos e nenhum comentário nem answered_at é alterado", async () => {
    const surveyId = "11111111-2222-3333-4444-555555555555";
    mockSupabase.tables.surveys.push({
      id: surveyId,
      card_code: "C001",
      card_name: "Empresa Alfa",
      contact_name: "Maria",
      phone: "+5591988887777",
      status: "sent",
      dispatch_category: "campaigns",
      environment: "production",
      comment: "Comentário original intacto",
      answered_at: null,
    });

    const token = generateSurveyToken(surveyId);
    const url = `https://nps.example.com/api/public/campanha/acesso?id=${surveyId}&token=${token}`;

    const req1 = new Request(url, {
      method: "GET",
      headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" },
    });
    const req2 = new Request(url, {
      method: "GET",
      headers: { "user-agent": "Mozilla/5.0 (Linux; Android 14)" },
    });

    const [res1, res2] = await Promise.all([
      handleCampaignClickRequest(req1),
      handleCampaignClickRequest(req2),
    ]);

    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);

    assert.equal(mockSupabase.tables.campaign_click_events.length, 2);
    assert.equal(mockSupabase.tables.campaign_click_events[0].survey_id, surveyId);
    assert.equal(mockSupabase.tables.campaign_click_events[0].is_automated_preview, false);

    const surveyRow = mockSupabase.tables.surveys[0];
    assert.equal(surveyRow.comment, "Comentário original intacto");
    assert.equal(surveyRow.answered_at, null);
  });
});

describe("Pesquisa de satisfação em sequência (6 perguntas)", () => {
  const phone = "5591988887777";
  let messageSeq = 0;

  async function replyContent(
    content: Record<string, unknown>,
  ): Promise<string | null> {
    process.env.ZENVIA_WEBHOOK_SECRET = "webhook-secret-with-at-least-32-chars-0123456789";
    const before = zenviaState.sentCalls.length;
    const handlers = (ZenviaWebhookRoute.options as any).server.handlers;
    const res: Response = await handlers.POST({
      request: new Request("https://nps.example.com/api/public/zenvia/webhook", {
        method: "POST",
        headers: { "x-zenvia-token": process.env.ZENVIA_WEBHOOK_SECRET },
        body: JSON.stringify({
          id: `seq-${++messageSeq}`,
          type: "MESSAGE",
          direction: "IN",
          channel: "whatsapp",
          message: { from: phone, direction: "IN", contents: [content] },
        }),
      }),
    });
    assert.equal(res.status, 200);
    return zenviaState.sentCalls.slice(before).at(-1)?.text ?? null;
  }

  async function reply(text: string): Promise<string | null> {
    return replyContent({ type: "text", text });
  }

  function startSurvey(templateName = "[6 PERGUNTAS] Saudação") {
    mockSupabase.reset();
    zenviaState.reset();
    mockSupabase.tables.message_templates.push({ id: "tpl", name: templateName, type: "pesquisa" });
    mockSupabase.tables.surveys.push({
      id: "survey-seq",
      card_code: "C001",
      phone: `+${phone}`,
      status: "sent",
      sent_at: new Date().toISOString(),
      template_id: "tpl",
      environment: "production",
      score: null,
      comment: null,
      answered_at: null,
      survey_step: 0,
      answers: {},
    });
    return () => mockSupabase.tables.surveys[0];
  }

  test("faz as 6 perguntas em ordem, repete a inválida e guarda nota e comentário", async () => {
    const survey = startSurvey();
    assert.equal(await reply("Olá! Nosso atendimento é das 8h às 18h."), null);
    assert.match((await reply("OK"))!, /Pergunta 1 de 6/);
    assert.match((await reply("muito bom"))!, /Não entendi[^]*Pergunta 1 de 6/);
    assert.match((await reply("10"))!, /Pergunta 2 de 6/);
    assert.match((await reply("nota 4"))!, /Pergunta 3 de 6/);
    assert.match((await reply("9/10"))!, /Pergunta 4 de 6/);
    assert.match((await reply("8"))!, /Pergunta 5 de 6/);
    assert.match((await reply("0"))!, /Pergunta 6 de 6/);
    assert.match((await reply("7"))!, /o que aconteceu/);
    assert.match((await reply("Atrasou 3 dias e quase tive que cancelar"))!, /Agradecemos/);
    assert.equal(await reply("obrigado"), null);

    assert.equal(survey().status, "answered");
    assert.equal(survey().score, null);
    assert.equal(survey().comment, "Atrasou 3 dias e quase tive que cancelar");
    assert.deepEqual(survey().answers, {
      produto: 10,
      entrega: 4,
      recebimento: 9,
      atendimento: 8,
      faturamento: null,
      pagamento: 7,
    });
  });

  test("só notas altas encerram com agradecimento, sem pedir comentário", async () => {
    startSurvey();
    await reply("sim");
    for (let i = 0; i < 5; i++) await reply("9");
    assert.match((await reply("10"))!, /Muito obrigado/);
  });

  test("falha ao enviar a próxima pergunta não perde a vez do cliente", async () => {
    const survey = startSurvey();
    await reply("ok");
    zenviaState.shouldFailSend = true;
    await reply("9");
    assert.equal(survey().survey_step, 1);
    zenviaState.shouldFailSend = false;
    assert.match((await reply("9"))!, /Pergunta 2 de 6/);
  });

  test("SAIR no meio interrompe a pesquisa", async () => {
    startSurvey();
    await reply("ok");
    assert.match((await reply("SAIR"))!, /descadastrado/);
    assert.equal(await reply("9"), null);
  });

  test("modelo antigo continua com nota única de 0 a 10", async () => {
    const survey = startSurvey("Pesquisa NPS Inicial");
    await reply("9");
    assert.equal(survey().score, 9);
    assert.equal(survey().survey_step, 0);
  });

  test("usa os textos customizados das 6 perguntas salvos em app_settings no fluxo real do webhook", async () => {
    startSurvey();
    mockSupabase.tables.app_settings[0].survey_sequence_config = {
      questions: [
        { key: "produto", label: "Sabor e qualidade", text: "Pergunta customizada 1: o produto chegou perfeito?" },
        { key: "entrega", label: "Entrega", text: "Pergunta customizada 2: a entrega foi no prazo?" },
        { key: "recebimento", label: "Recebimento", text: "Pergunta customizada 3: embalagem ok?" },
        { key: "atendimento", label: "Comercial", text: "Pergunta customizada 4: atendimento ok?" },
        { key: "faturamento", label: "Nota fiscal", text: "Pergunta customizada 5: NF correta?" },
        { key: "pagamento", label: "Pagamento", text: "Pergunta customizada 6: pagamento ok?" },
      ],
      scaleHint: "Dê uma nota de 1 a 10 (ou 0 se não se aplica).",
      commentRequest: "Conte para a Petruz o que podemos melhorar.",
      thanksPositive: "Obrigado customizado positivo!",
      thanksImprove: "Obrigado customizado pós-comentário!",
    };

    const q1 = await reply("OK");
    assert.match(q1!, /Pergunta customizada 1: o produto chegou perfeito\?/);
    assert.match(q1!, /Dê uma nota de 1 a 10/);

    for (let i = 0; i < 5; i++) await reply("10");
    const finalReply = await reply("9");
    assert.equal(finalReply, "Obrigado customizado positivo!");
  });

  test("filtro semanal resolveDateRange e opt-out em disparo de teste (card_code TESTE) não altera SAP", async () => {
    const { resolveDateRange } = await import("../src/core/utils/date.utils.ts");
    const weekRange = resolveDateRange("week", "2026-W50");
    assert.match(weekRange.from, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(weekRange.to, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(weekRange.from <= weekRange.to);

    const survey = startSurvey();
    survey().card_code = "TESTE";
    const out = await reply("SAIR");
    assert.match(out!, /descadastrado/);
    assert.match(survey().comment ?? "", /TESTE/);
  });

  test("inicia a pesquisa ao receber clique no botão Começar da Zenvia (com payload nps_comecar) e mantém as 6 perguntas uma por vez", async () => {
    const survey = startSurvey();
    const q1 = await replyContent({
      type: "text",
      text: "Começar",
      payload: "nps_comecar",
    });
    assert.match(q1!, /Pergunta 1 de 6/);
    assert.equal(survey().survey_step, 1);

    // Continua enviando uma pergunta por vez após cada nota
    assert.match((await reply("10"))!, /Pergunta 2 de 6/);
    assert.match((await reply("9"))!, /Pergunta 3 de 6/);
    assert.match((await reply("8"))!, /Pergunta 4 de 6/);
    assert.match((await reply("9"))!, /Pergunta 5 de 6/);
    assert.match((await reply("10"))!, /Pergunta 6 de 6/);
    assert.match((await reply("10"))!, /Muito obrigado/);
    assert.equal(survey().status, "answered");
  });

  test("reconhece botão por payload mesmo com rótulo diferente e mantém compatibilidade com textos sim e começar", async () => {
    // 1. Botão com payload nps_comecar e rótulo diferente
    startSurvey();
    const byPayload = await replyContent({
      type: "text",
      text: "Avaliar meu pedido",
      payload: "nps_comecar",
    });
    assert.match(byPayload!, /Pergunta 1 de 6/);

    // 2. Botão estruturado (type: "button")
    startSurvey();
    const byStructuredBtn = await replyContent({
      type: "button",
      button: { text: "Começar", payload: "nps_comecar" },
    });
    assert.match(byStructuredBtn!, /Pergunta 1 de 6/);

    // 3. Compatibilidade com respostas de texto: "sim" e "começar"
    startSurvey();
    assert.match((await reply("sim"))!, /Pergunta 1 de 6/);

    startSurvey();
    assert.match((await reply("começar"))!, /Pergunta 1 de 6/);

    // 4. Botão de descadastro via payload
    const surveyOptOut = startSurvey();
    surveyOptOut().card_code = "TESTE";
    const optOutMsg = await replyContent({
      type: "text",
      text: "Não quero receber",
      payload: "nps_sair",
    });
    assert.match(optOutMsg!, /descadastrado/);
  });

  test("ignora bloco type=json no webhook oficial da Zenvia v2 e reconhece botões COMEÇAR e SAIR (incluindo event.message)", async () => {
    const survey = startSurvey();
    process.env.ZENVIA_WEBHOOK_SECRET = "webhook-secret-with-at-least-32-chars-0123456789";
    const handlers = (ZenviaWebhookRoute.options as any).server.handlers;

    const beforeStart = zenviaState.sentCalls.length;
    const resStart: Response = await handlers.POST({
      request: new Request("https://nps.example.com/api/public/zenvia/webhook", {
        method: "POST",
        headers: { "x-zenvia-token": process.env.ZENVIA_WEBHOOK_SECRET },
        body: JSON.stringify({
          id: `seq-${++messageSeq}`,
          type: "MESSAGE",
          direction: "IN",
          channel: "WHATSAPP",
          event: {
            message: {
              id: "msg-btn-comecar",
              from: phone,
              direction: "IN",
              channel: "WHATSAPP",
              contents: [
                { type: "json", payload: { visitor: { firstName: "Maria" } } },
                { type: "text", text: "COMEÇAR", payload: "nps_comecar" },
              ],
            },
          },
        }),
      }),
    });
    assert.equal(resStart.status, 200);
    assert.match(zenviaState.sentCalls.slice(beforeStart).at(-1)?.text ?? "", /Pergunta 1 de 6/);
    assert.equal(survey().survey_step, 1);

    // Botão SAIR oficial com bloco json antes
    const surveyOptOut = startSurvey();
    surveyOptOut().card_code = "TESTE";
    const beforeSair = zenviaState.sentCalls.length;
    const resSair: Response = await handlers.POST({
      request: new Request("https://nps.example.com/api/public/zenvia/webhook", {
        method: "POST",
        headers: { "x-zenvia-token": process.env.ZENVIA_WEBHOOK_SECRET },
        body: JSON.stringify({
          id: `seq-${++messageSeq}`,
          type: "MESSAGE",
          direction: "IN",
          channel: "WHATSAPP",
          message: {
            id: "msg-btn-sair",
            from: phone,
            direction: "IN",
            channel: "WHATSAPP",
            contents: [
              { type: "json", payload: { visitor: { firstName: "Maria" } } },
              { type: "text", text: "SAIR", payload: "nps_sair" },
            ],
          },
        }),
      }),
    });
    assert.equal(resSair.status, 200);
    assert.match(zenviaState.sentCalls.slice(beforeSair).at(-1)?.text ?? "", /descadastrado/);
    assert.match(surveyOptOut().comment ?? "", /OPT-OUT VIA WHATSAPP/);
  });

  test("valida variáveis do template Zenvia contra nome, cliente, numero_nf e data", async () => {
    const { validateZenviaNpsTemplate } = await import(
      "../src/features/templates/zenvia-validation.ts"
    );

    const validResult = validateZenviaNpsTemplate({
      zenviaText: "Olá {{nome}} da {{cliente}}, NF {{numero_nf}} em {{data}}.",
      buttons: [
        { type: "QUICK_REPLY", text: "COMEÇAR", payload: "nps_comecar" },
        { type: "QUICK_REPLY", text: "SAIR", payload: "nps_sair" },
      ],
    });
    assert.deepEqual(validResult.incompatibleVariables, []);
    assert.equal(validResult.hasStartButton, true);
    assert.equal(validResult.hasOptOutButton, true);

    const invalidResult = validateZenviaNpsTemplate({
      zenviaText: "Olá {{1}}, pedido {{numero_pedido}} da {{nome}}.",
    });
    assert.deepEqual(invalidResult.incompatibleVariables, ["1", "numero_pedido"]);
    assert.equal(invalidResult.hasPositionalVariables, true);
  });

  test("envia botões Sim e Não no pedido de comentário e trata clique em Sim, Não e texto direto", async () => {
    const { isTestSurvey } = await import("../src/features/surveys/types.ts");
    assert.equal(isTestSurvey({ environment: "test", card_code: "C001" }), true);
    assert.equal(isTestSurvey({ environment: "production", card_code: "TESTE" }), true);
    assert.equal(isTestSurvey({ environment: "production", card_code: "C001" }), false);

    // 1. Nota baixa envia pedido de comentário com botões Sim e Não -> clique em Sim -> comentário em texto
    const surveySim = startSurvey();
    await reply("COMEÇAR");
    for (let i = 0; i < 5; i++) await reply("8");
    const commentPrompt = await reply("4");
    assert.match(commentPrompt!, /contar brevemente/);
    const lastSent = zenviaState.sentCalls.at(-1);
    assert.equal(lastSent?.kind, "buttons");
    assert.deepEqual(lastSent?.buttons, [
      { id: "comment_yes", title: "Sim" },
      { id: "comment_no", title: "Não" },
    ]);

    const promptAfterSim = await replyContent({
      type: "text",
      text: "Sim",
      payload: "comment_yes",
    });
    assert.match(promptAfterSim!, /Pode digitar seu comentário/);
    assert.equal(surveySim().survey_step, 7);

    const thanksAfterComment = await reply("A caixa chegou amassada.");
    assert.match(thanksAfterComment!, /Agradecemos por nos contar/);
    assert.equal(surveySim().comment, "A caixa chegou amassada.");
    assert.equal(surveySim().survey_step, 8);

    // 2. Clique em Não encerra sem comentário
    const surveyNao = startSurvey();
    await reply("COMEÇAR");
    for (let i = 0; i < 5; i++) await reply("9");
    await reply("5");
    const thanksAfterNao = await replyContent({
      type: "text",
      text: "Não",
      payload: "comment_no",
    });
    assert.match(thanksAfterNao!, /Agradecemos por nos contar/);
    assert.equal(surveyNao().comment, null);
    assert.equal(surveyNao().survey_step, 8);
  });

  test("preenche a variável {{mensagem}} nos envios de template de campanha", async () => {
    const { buildTemplateVariables } = await import("@/integrations/zenvia/zenvia.server");
    const vars = buildTemplateVariables({
      contactName: "Maria",
      cardName: "Empresa Teste",
      campaignMessage: "Feliz Natal!\nhttps://zenvia.example.com/campanha",
    });
    assert.equal(vars.cliente, "Empresa Teste");
    assert.equal(vars.mensagem, "Feliz Natal! https://zenvia.example.com/campanha");

    mockSupabase.reset();
    zenviaState.reset();
    sapMock.partners.clear();
    clearBpContactCache();
    const today = new Date("2026-12-15T13:00:00.000Z");
    sapMock.partners.set("C999", {
      CardCode: "C999",
      CardName: "Empresa Natal LTDA",
      ContactPerson: "João",
      Cellular: "91990000999",
      U_RecebePesquisa: "1",
    });

    const tpl = {
      id: "tpl-campanha",
      name: "Campanha Natal",
      type: "pontual",
      body: "um Feliz Natal para {{nome}}! Acesse: https://zenvia.example.com/natal",
      zenvia_template_id: "20bcda91-f1e8-4d1a-84f5-9a4103ce7e82",
      active: true,
    };
    mockSupabase.tables.message_templates.push(tpl);
    mockSupabase.tables.schedules.push({
      id: "sch-campanha-1",
      name: "[PONTUAL] Campanha Natal",
      period: "rel:one_off",
      template_id: "tpl-campanha",
      run_time: "09:00",
      enabled: true,
      audience_card_codes: ["C999"],
      last_run_at: null,
      locked_until: null,
      locked_by: null,
    });

    const summary = await RelationshipProcessorService.processSchedule(
      {
        id: "sch-campanha-1",
        name: "[PONTUAL] Campanha Natal",
        period: "rel:one_off",
        audience_card_codes: ["C999"],
        last_run_at: null,
        message_templates: tpl as any,
      },
      "production",
      "https://nps.example.com",
      { now: today },
    );

    assert.equal(summary.error, undefined);
    assert.equal(summary.sent, 1);
    const sent = zenviaState.sentCalls.at(-1);
    assert.equal(sent?.kind, "template");
    assert.equal(sent?.templateId, "20bcda91-f1e8-4d1a-84f5-9a4103ce7e82");
    assert.equal(
      sent?.fields?.mensagem,
      "um Feliz Natal para João! Acesse: https://zenvia.example.com/natal",
    );
  });

  test("exportação CSV usa rótulo sem emojis e formata telefone de forma legível", async () => {
    const { getSurveyDispatchCategoryPlainLabel, formatPhoneForCsv } = await import(
      "@/features/surveys/types"
    );
    assert.equal(getSurveyDispatchCategoryPlainLabel("nps"), "Pesquisa NPS");
    assert.equal(getSurveyDispatchCategoryPlainLabel("birthday"), "Aniversário");
    assert.equal(getSurveyDispatchCategoryPlainLabel("campaigns"), "Outras Campanhas");
    assert.equal(getSurveyDispatchCategoryPlainLabel("winback"), "Dias sem Comprar");

    assert.equal(formatPhoneForCsv("5591985439179"), "+55 (91) 98543-9179");
    assert.equal(formatPhoneForCsv("+5591985439179"), "+55 (91) 98543-9179");
    assert.equal(formatPhoneForCsv("91985439179"), "(91) 98543-9179");
    assert.equal(formatPhoneForCsv(""), "");
  });

  test("suporta quantidade configurável de perguntas NPS (ex: 5 perguntas e até 10)", async () => {
    const {
      extractSurveySequenceConfig,
      getCommentStep,
      getDoneStep,
      isSequenceFinished,
    } = await import("@/features/surveys/sequence");

    const custom5 = extractSurveySequenceConfig({
      survey_sequence_config: {
        questions: [
          { key: "produto", label: "Q1", text: "Pergunta 1?" },
          { key: "entrega", label: "Q2", text: "Pergunta 2?" },
          { key: "recebimento", label: "Q3", text: "Pergunta 3?" },
          { key: "atendimento", label: "Q4", text: "Pergunta 4?" },
          { key: "pagamento", label: "Q5", text: "Pergunta 5?" },
        ],
      },
    });
    assert.equal(custom5.questions.length, 5);
    assert.equal(getCommentStep(custom5), 6);
    assert.equal(getDoneStep(custom5), 7);

    const custom12 = extractSurveySequenceConfig({
      survey_sequence_config: {
        questions: Array.from({ length: 12 }, (_, i) => ({
          key: `p_${i + 1}`,
          label: `Item ${i + 1}`,
          text: `Como avalia item ${i + 1}?`,
        })),
      },
    });
    assert.equal(custom12.questions.length, 10);

    const survey5 = startSurvey();
    mockSupabase.tables.app_settings[0] = {
      ...(mockSupabase.tables.app_settings[0] ?? { id: 1 }),
      survey_sequence_config: custom5,
    };

    assert.match((await reply("OK"))!, /Pergunta 1 de 5/);
    for (let i = 1; i <= 4; i++) {
      assert.match((await reply("9"))!, new RegExp(`Pergunta ${i + 1} de 5`));
    }
    assert.match((await reply("4"))!, /contar brevemente/);
    assert.equal(survey5().survey_step, 6);
    assert.equal(isSequenceFinished(survey5().answers, custom5), true);

    assert.match((await reply("Entrega demorou"))!, /Agradecemos/);
    assert.equal(survey5().survey_step, 7);
    assert.equal(survey5().comment, "Entrega demorou");
  });

  test("fluxo NPS Fornecedor usa escala 0 a 10, variáveis de pedido e templates isolados do NPS Cliente", async () => {
    const { buildTemplateVariables, renderTemplate } = await import(
      "@/integrations/zenvia/zenvia.server"
    );
    const { getTemplateAudience } = await import("@/features/templates/types");
    const { getSurveyAudience } = await import("@/features/surveys/types");

    const supVars = buildTemplateVariables({
      contactName: "Carlos",
      cardName: "Fornecedor Alpha",
      docNum: 7788,
    });
    assert.equal(supVars.nome_contato, "Carlos");
    assert.equal(supVars.fornecedor, "Fornecedor Alpha");
    assert.equal(supVars.numero_pedido, "7788");

    const rendered = renderTemplate(
      "Olá, {{nome_contato}}! Pedido {{numero_pedido}} com a {{fornecedor}}.",
      supVars,
    );
    assert.equal(rendered, "Olá, Carlos! Pedido 7788 com a Fornecedor Alpha.");

    mockSupabase.reset();
    zenviaState.reset();

    const supInitial = {
      id: "tpl-sup-init",
      name: "[FORNECEDOR] Inicial",
      type: "fornecedor_inicial",
      audience_type: "supplier",
      body: "Olá {{nome_contato}}! Pedido {{numero_pedido}}.",
      active: true,
    };
    const supDetractor = {
      id: "tpl-sup-det",
      name: "[FORNECEDOR] Detratores",
      type: "fornecedor_intervalo",
      audience_type: "supplier",
      min_score: 0,
      max_score: 6,
      body: "Obrigado {{nome_contato}}, vamos analisar o pedido {{numero_pedido}}.",
      active: true,
    };
    const custDetractor = {
      id: "tpl-cust-det",
      name: "Resposta Cliente 0-6",
      type: "resposta_ruim",
      audience_type: "customer",
      min_score: 0,
      max_score: 6,
      body: "RESPOSTA CLIENTE NAO DEVE SER USADA",
      is_default: true,
      active: true,
    };
    mockSupabase.tables.message_templates.push(supInitial, supDetractor, custDetractor);

    assert.equal(getTemplateAudience(supInitial), "supplier");
    assert.equal(getTemplateAudience(custDetractor), "customer");

    mockSupabase.tables.surveys.push({
      id: "survey-sup-1",
      card_code: "F001",
      card_name: "Fornecedor Alpha",
      contact_name: "Carlos",
      sap_doc_num: 7788,
      phone: `+${phone}`,
      status: "sent",
      sent_at: new Date().toISOString(),
      template_id: supInitial.id,
      dispatch_category: "nps_supplier",
      audience_type: "supplier",
      environment: "production",
      score: null,
      comment: null,
      answered_at: null,
      survey_step: 0,
      answers: {},
    });
    assert.equal(getSurveyAudience(mockSupabase.tables.surveys[0] as any), "supplier");

    const replyText = await reply("4");
    assert.equal(replyText, "Obrigado Carlos, vamos analisar o pedido 7788.");
    assert.equal(mockSupabase.tables.surveys[0].status, "answered");
    assert.equal(mockSupabase.tables.surveys[0].score, 4);
  });

  test("números fora do range tentam mais 3x e encerram atendimento na 4ª tentativa inválida", async () => {
    const survey = startSurvey();
    assert.match((await reply("OK"))!, /Pergunta 1 de 6/);

    assert.match((await reply("15"))!, /1 a 10.*Tentativa 1 de 3[^]*Pergunta 1 de 6/);
    assert.equal(survey().survey_step, 1);
    assert.equal(survey().answers._invalid, 1);

    assert.match((await reply("99"))!, /1 a 10.*Tentativa 2 de 3[^]*Pergunta 1 de 6/);
    assert.equal(survey().survey_step, 1);
    assert.equal(survey().answers._invalid, 2);

    assert.match((await reply("qualquer coisa"))!, /Tentativa 3 de 3[^]*Pergunta 1 de 6/);
    assert.equal(survey().survey_step, 1);
    assert.equal(survey().answers._invalid, 3);

    const closing = await reply("12");
    assert.match(closing!, /encerrando este atendimento/i);
    assert.equal(survey().survey_step, 8);
    assert.equal(survey().status, "answered");
    assert.equal(survey().answers._invalid, undefined);

    // Após encerramento, novas mensagens não reabrem a sequência
    assert.equal(await reply("10"), null);
  });
});

describe("Campanha pontual para todos os clientes com exclusão por grupo e subgrupo", () => {
  test("envia para todos os elegíveis quando não há CardCodes/filtros e exclui grupos/subgrupos selecionados", async () => {
    sapMock.partners.set("C_ALL_1", {
      CardCode: "C_ALL_1",
      CardName: "Cliente Elegível 1",
      ContactPerson: "Ana",
      Cellular: "91991111111",
      GroupCode: 101,
      U_Subgrupo: "VAREJO",
      U_RecebePesquisa: null,
    });
    sapMock.partners.set("C_ALL_OPT_OUT", {
      CardCode: "C_ALL_OPT_OUT",
      CardName: "Cliente Opt Out",
      ContactPerson: "Beto",
      Cellular: "91992222222",
      GroupCode: 101,
      U_Subgrupo: "VAREJO",
      U_RecebePesquisa: "N",
    });
    sapMock.partners.set("C_ALL_GRP", {
      CardCode: "C_ALL_GRP",
      CardName: "Cliente Grupo Excluído",
      ContactPerson: "Caio",
      Cellular: "91993333333",
      GroupCode: 102,
      U_Subgrupo: "ATACADO",
      U_RecebePesquisa: "1",
    });
    sapMock.partners.set("C_ALL_SUB", {
      CardCode: "C_ALL_SUB",
      CardName: "Cliente Subgrupo Excluído",
      ContactPerson: "Dani",
      Cellular: "91994444444",
      GroupCode: 101,
      U_Subgrupo: "DISTRIBUIDOR",
      U_RecebePesquisa: "1",
    });

    // Sem filtros nem CardCodes: inclui todos os 3 com consentimento, exclui apenas C_ALL_OPT_OUT
    const previewAll = await RelationshipProcessorService.previewOneOffCampaign([]);
    assert.equal(previewAll.finalRecipientsCount, 3);
    assert.equal(previewAll.noConsentCount, 1);

    // Excluindo Grupo 102 e Subgrupo 101:DISTRIBUIDOR: sobra apenas C_ALL_1
    const previewFiltered = await RelationshipProcessorService.previewOneOffCampaign([
      "EXCLUDE_GROUP:102",
      "EXCLUDE_SUBGROUP:101:DISTRIBUIDOR",
    ]);
    assert.equal(previewFiltered.finalRecipientsCount, 1);
    assert.equal(previewFiltered.finalRecipients[0]?.cardCode, "C_ALL_1");
    assert.equal(previewFiltered.blockedSubgroupCount, 2);
  });
});
