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
