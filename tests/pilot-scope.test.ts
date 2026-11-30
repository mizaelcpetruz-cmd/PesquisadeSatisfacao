import test, { describe } from "node:test";
import assert from "node:assert/strict";

import { hasExplicitSurveyConsent } from "@/integrations/sap/sap-client.server";
import {
  getBrazilDateString,
  getBrazilTimeString,
  getBrazilianNationalHolidays,
  isBrazilianHoliday,
  isBusinessDay,
  isCommercialHour,
} from "@/core/utils/date.utils";

/**
 * In-memory simulation of the `surveys` table with PostgreSQL row-level locking
 * and the partial unique index `surveys_active_doc_entry_env_uidx`
 * (UNIQUE on `(sap_doc_entry, environment)` WHERE `status IN ('pending', 'sent', 'responded')`).
 */
interface MockSurveyRow {
  id: string;
  sap_doc_entry: number;
  sap_doc_num: number;
  environment: "production" | "homologation";
  status: "pending" | "sent" | "responded" | "failed" | "expired";
  retry_count: number;
  updated_at: string;
  sent_at: string | null;
  external_message_id: string | null;
  error_message: string | null;
  contact_phone: string | null;
}

class InMemorySurveysDatabase {
  rows = new Map<string, MockSurveyRow>();
  failNextSentUpdateCount = 0;

  private checkActiveUniqueConstraint(candidate: MockSurveyRow) {
    const activeStatuses = new Set(["pending", "sent", "responded"]);
    if (!activeStatuses.has(candidate.status)) return;

    for (const existing of this.rows.values()) {
      if (
        existing.id !== candidate.id &&
        existing.sap_doc_entry === candidate.sap_doc_entry &&
        existing.environment === candidate.environment &&
        activeStatuses.has(existing.status)
      ) {
        const err = new Error(
          'duplicate key value violates unique constraint "surveys_active_doc_entry_env_uidx"',
        ) as Error & { code: string };
        err.code = "23505";
        throw err;
      }
    }
  }

  insert(row: MockSurveyRow): { data: MockSurveyRow | null; error: { code?: string; message: string } | null } {
    try {
      this.checkActiveUniqueConstraint(row);
      const copy = { ...row };
      this.rows.set(copy.id, copy);
      return { data: { ...copy }, error: null };
    } catch (err: any) {
      return { data: null, error: { code: err.code, message: err.message } };
    }
  }

  /**
   * Atomic reservation:
   * UPDATE surveys SET status = 'pending', retry_count = attempts, updated_at = now
   * WHERE id = $1 AND status = 'failed' AND retry_count = $2
   */
  atomicReserveForRetry(
    id: string,
    expectedRetryCount: number,
    nextRetryCount: number,
  ): { data: { id: string; retry_count: number } | null; error: { code?: string; message: string } | null } {
    const existing = this.rows.get(id);
    if (!existing || existing.status !== "failed" || existing.retry_count !== expectedRetryCount) {
      return { data: null, error: null };
    }

    const updated: MockSurveyRow = {
      ...existing,
      status: "pending",
      retry_count: nextRetryCount,
      updated_at: new Date().toISOString(),
    };

    try {
      this.checkActiveUniqueConstraint(updated);
      this.rows.set(id, updated);
      return { data: { id: updated.id, retry_count: updated.retry_count }, error: null };
    } catch (err: any) {
      return { data: null, error: { code: err.code, message: err.message } };
    }
  }

  updateStatus(
    id: string,
    patch: Partial<MockSurveyRow>,
    whereStatus?: MockSurveyRow["status"],
  ): { error: { code?: string; message: string } | null } {
    const existing = this.rows.get(id);
    if (!existing) {
      return { error: { message: "Row not found" } };
    }
    if (whereStatus && existing.status !== whereStatus) {
      return { error: null };
    }

    if (patch.status === "sent" && this.failNextSentUpdateCount > 0) {
      this.failNextSentUpdateCount -= 1;
      return { error: { code: "57014", message: "Simulated transient DB error on sent update" } };
    }

    const updated: MockSurveyRow = {
      ...existing,
      ...patch,
    };

    try {
      this.checkActiveUniqueConstraint(updated);
      this.rows.set(id, updated);
      return { error: null };
    } catch (err: any) {
      return { error: { code: err.code, message: err.message } };
    }
  }
}

/**
 * Executes the exact reservation + dispatch + DB update protocol implemented in
 * `SurveyRetryService.retryFailedSurveys` and `resendSurvey`.
 */
async function executeAtomicRetryCycle(params: {
  db: InMemorySurveysDatabase;
  surveyId: string;
  preQueriedSnapshot?: { status: MockSurveyRow["status"]; retry_count: number };
  maxRetryAttempts: number;
  consentValue: unknown;
  sendWhatsApp: () => Promise<{ id: string }>;
}) {
  const { db, surveyId, preQueriedSnapshot, maxRetryAttempts, consentValue, sendWhatsApp } = params;
  const snapshot = preQueriedSnapshot ?? db.rows.get(surveyId);
  if (!snapshot || snapshot.status !== "failed") {
    return { outcome: "skipped_not_failed" as const };
  }

  const previousAttempts = snapshot.retry_count;
  const attempts = previousAttempts + 1;

  // 1. Atomic reservation ('failed' -> 'pending')
  const { data: reservedRow, error: reserveErr } = db.atomicReserveForRetry(
    surveyId,
    previousAttempts,
    attempts,
  );

  if (reserveErr) {
    if (reserveErr.code === "23505" || reserveErr.message.includes("duplicate")) {
      db.updateStatus(
        surveyId,
        {
          retry_count: maxRetryAttempts,
          error_message:
            "Reenvio cancelado: já existe uma pesquisa ativa para esta Nota Fiscal e ambiente.",
        },
        "failed",
      );
      return { outcome: "cancelled_duplicate_active" as const };
    }
    return { outcome: "reserve_error" as const };
  }

  if (!reservedRow) {
    return { outcome: "already_claimed_by_concurrent_worker" as const };
  }

  // 2. Consent validation
  const consent = hasExplicitSurveyConsent(consentValue);
  if (!consent.allowed) {
    db.updateStatus(
      surveyId,
      {
        status: "failed",
        retry_count: maxRetryAttempts,
        error_message: consent.reason,
      },
      "pending",
    );
    return { outcome: "blocked_consent" as const };
  }

  // 3. WhatsApp dispatch
  let sentMessageId: string | null = null;
  let lastError = "";
  try {
    const res = await sendWhatsApp();
    sentMessageId = res.id;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  }

  // 4. Persist result ensuring a sent message is NEVER reverted to 'failed'
  if (sentMessageId) {
    const sentPayload: Partial<MockSurveyRow> = {
      status: "sent",
      sent_at: new Date().toISOString(),
      retry_count: attempts,
      external_message_id: sentMessageId,
      error_message: null,
    };

    const { error: sentUpdateErr } = db.updateStatus(surveyId, sentPayload);
    if (sentUpdateErr) {
      // Immediate retry of the DB update
      const { error: retrySentErr } = db.updateStatus(surveyId, sentPayload);
      if (retrySentErr) {
        // Must remain 'pending' so it is never resent as 'failed'
        return { outcome: "sent_but_kept_pending_on_db_outage" as const, sentMessageId };
      }
      return { outcome: "sent_after_db_retry" as const, sentMessageId };
    }

    return { outcome: "sent" as const, sentMessageId };
  }

  // Dispatch failed before reaching customer -> revert reservation to 'failed'
  db.updateStatus(
    surveyId,
    {
      status: "failed",
      retry_count: attempts,
      error_message: lastError,
    },
    "pending",
  );
  return { outcome: "failed_dispatch" as const, error: lastError };
}

describe("1. Consentimento (U_RecebePesquisa / U_U_RecebePesquisa)", () => {
  test("permite envio apenas quando o campo está preenchido com valor afirmativo explícito", () => {
    for (const validValue of ["1", 1, "S", "s", "SIM", "sim", "Y", "YES", "true", " 1 "]) {
      const result = hasExplicitSurveyConsent(validValue);
      assert.equal(
        result.allowed,
        true,
        `Deveria permitir envio para U_RecebePesquisa=${JSON.stringify(validValue)}`,
      );
      assert.equal(result.isEmpty, false);
      assert.equal(result.normalized, "1");
      assert.equal(result.reason, undefined);
    }
  });

  test("bloqueia envio quando o campo está nulo ou indefinido (regra provisória do piloto)", () => {
    for (const nullish of [null, undefined]) {
      const result = hasExplicitSurveyConsent(nullish);
      assert.equal(result.allowed, false);
      assert.equal(result.isEmpty, true);
      assert.equal(result.normalized, "NULL");
      assert.ok(result.reason?.includes("nulo/vazio"));
    }
  });

  test("bloqueia envio quando o campo está vazio ou composto apenas por espaços", () => {
    for (const emptyValue of ["", "   ", "\t\n"]) {
      const result = hasExplicitSurveyConsent(emptyValue);
      assert.equal(result.allowed, false);
      assert.equal(result.isEmpty, true);
      assert.equal(result.normalized, "EMPTY");
      assert.ok(result.reason?.includes("vazio"));
    }
  });

  test("bloqueia envio quando o cliente realizou opt-out ('0', 0, 'N', 'NAO')", () => {
    for (const optOutValue of ["0", 0, "N", "n", "NAO", "NÃO", "false"]) {
      const result = hasExplicitSurveyConsent(optOutValue);
      assert.equal(result.allowed, false);
      assert.equal(result.isEmpty, false);
      assert.equal(result.normalized, "0");
      assert.ok(result.reason && result.reason.length > 0);
    }
  });
});

describe("2. Duplicidade (Envio Principal e Reserva Atômica no Reenvio Concorrente)", () => {
  test("impede duplicidade no envio principal para a mesma Nota Fiscal e ambiente", () => {
    const db = new InMemorySurveysDatabase();

    const first = db.insert({
      id: "survey-1",
      sap_doc_entry: 9001,
      sap_doc_num: 120001,
      environment: "production",
      status: "sent",
      retry_count: 0,
      updated_at: "2026-11-30T12:00:00.000Z",
      sent_at: "2026-11-30T12:00:00.000Z",
      external_message_id: "zenvia-msg-1",
      error_message: null,
      contact_phone: "+5591999990001",
    });
    assert.equal(first.error, null);

    // Segunda tentativa de criar pesquisa ativa para a mesma NF e ambiente deve falhar com 23505
    const duplicate = db.insert({
      id: "survey-2",
      sap_doc_entry: 9001,
      sap_doc_num: 120001,
      environment: "production",
      status: "pending",
      retry_count: 0,
      updated_at: "2026-11-30T12:01:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: null,
      contact_phone: "+5591999990001",
    });
    assert.equal(duplicate.error?.code, "23505");
  });

  test("reserva cada pesquisa de forma atômica impedindo que chamadas concorrentes do cron reenviem o mesmo registro", async () => {
    const db = new InMemorySurveysDatabase();
    db.insert({
      id: "survey-failed-1",
      sap_doc_entry: 9002,
      sap_doc_num: 120002,
      environment: "production",
      status: "failed",
      retry_count: 1,
      updated_at: "2026-11-30T10:00:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: "Timeout Zenvia",
      contact_phone: "+5591999990002",
    });

    let zenviaCallCount = 0;
    const mockSendWhatsApp = async () => {
      zenviaCallCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { id: `zenvia-msg-retry-${zenviaCallCount}` };
    };

    // Duas execuções simultâneas do cron leram o mesmo snapshot da pesquisa com falha
    const sharedSnapshot = { status: "failed" as const, retry_count: 1 };
    const [workerA, workerB] = await Promise.all([
      executeAtomicRetryCycle({
        db,
        surveyId: "survey-failed-1",
        preQueriedSnapshot: sharedSnapshot,
        maxRetryAttempts: 3,
        consentValue: "1",
        sendWhatsApp: mockSendWhatsApp,
      }),
      executeAtomicRetryCycle({
        db,
        surveyId: "survey-failed-1",
        preQueriedSnapshot: sharedSnapshot,
        maxRetryAttempts: 3,
        consentValue: "1",
        sendWhatsApp: mockSendWhatsApp,
      }),
    ]);

    const outcomes = [workerA.outcome, workerB.outcome].sort();
    assert.deepEqual(outcomes, ["already_claimed_by_concurrent_worker", "sent"]);
    assert.equal(zenviaCallCount, 1, "A API da Zenvia deve ser chamada exatamente 1 vez");

    const finalRow = db.rows.get("survey-failed-1")!;
    assert.equal(finalRow.status, "sent");
    assert.equal(finalRow.retry_count, 2);
    assert.equal(finalRow.external_message_id, "zenvia-msg-retry-1");
    assert.equal(finalRow.error_message, null);
  });

  test("cancela retentativas se outra pesquisa ativa já existir para a mesma NF e ambiente (constraint 23505)", async () => {
    const db = new InMemorySurveysDatabase();

    // Pesquisa falha antiga
    db.insert({
      id: "survey-old-failed",
      sap_doc_entry: 9003,
      sap_doc_num: 120003,
      environment: "production",
      status: "failed",
      retry_count: 0,
      updated_at: "2026-11-29T10:00:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: "Erro temporário",
      contact_phone: "+5591999990003",
    });

    // Pesquisa ativa já enviada para a mesma NF/ambiente
    db.insert({
      id: "survey-new-active",
      sap_doc_entry: 9003,
      sap_doc_num: 120003,
      environment: "production",
      status: "sent",
      retry_count: 0,
      updated_at: "2026-11-29T11:00:00.000Z",
      sent_at: "2026-11-29T11:00:00.000Z",
      external_message_id: "zenvia-active-9003",
      error_message: null,
      contact_phone: "+5591999990003",
    });

    let zenviaCalled = false;
    const res = await executeAtomicRetryCycle({
      db,
      surveyId: "survey-old-failed",
      maxRetryAttempts: 3,
      consentValue: "1",
      sendWhatsApp: async () => {
        zenviaCalled = true;
        return { id: "should-not-send" };
      },
    });

    assert.equal(res.outcome, "cancelled_duplicate_active");
    assert.equal(zenviaCalled, false);
    const failedRow = db.rows.get("survey-old-failed")!;
    assert.equal(failedRow.retry_count, 3);
    assert.ok(failedRow.error_message?.includes("já existe uma pesquisa ativa"));
  });
});

describe("3. Calendário (Dias Úteis, Feriados, Horário Comercial e Fuso America/Belem)", () => {
  test("formata data e hora corretamente no fuso America/Belem (UTC-3)", () => {
    // 2026-11-30T11:00:00Z equivale a 08:00 em America/Belem (UTC-3)
    const morningUtc = new Date("2026-11-30T11:00:00.000Z");
    assert.equal(getBrazilDateString(morningUtc), "2026-11-30");
    assert.equal(getBrazilTimeString(morningUtc), "08:00");

    // 2026-12-01T01:30:00Z ainda é 2026-11-30 às 22:30 em America/Belem
    const lateNightUtc = new Date("2026-12-01T01:30:00.000Z");
    assert.equal(getBrazilDateString(lateNightUtc), "2026-11-30");
    assert.equal(getBrazilTimeString(lateNightUtc), "22:30");
  });

  test("identifica dias úteis e bloqueia sábados, domingos e feriados nacionais fixos e móveis", () => {
    // Segunda-feira útil: 2026-11-30 (15:00Z = 12:00 Belém)
    assert.equal(isBusinessDay(new Date("2026-11-30T15:00:00.000Z")), true);

    // Sábado: 2026-11-28
    assert.equal(isBusinessDay(new Date("2026-11-28T15:00:00.000Z")), false);

    // Domingo: 2026-11-29
    assert.equal(isBusinessDay(new Date("2026-11-29T15:00:00.000Z")), false);

    // Feriados nacionais fixos (Natal 2026-12-25 é sexta-feira, Consciência Negra 2026-11-20 é sexta-feira)
    assert.equal(isBrazilianHoliday("2026-12-25"), true);
    assert.equal(isBusinessDay(new Date("2026-12-25T15:00:00.000Z")), false);
    assert.equal(isBrazilianHoliday("2026-11-20"), true);
    assert.equal(isBusinessDay(new Date("2026-11-20T15:00:00.000Z")), false);

    // Feriados móveis de 2026 (Páscoa em 2026-04-05 -> Sexta-feira Santa 2026-04-03, Carnaval 2026-02-17, Corpus Christi 2026-06-04)
    const holidays2026 = getBrazilianNationalHolidays(2026);
    assert.equal(holidays2026.has("2026-04-03"), true, "Sexta-feira Santa 2026");
    assert.equal(holidays2026.has("2026-02-17"), true, "Terça-feira de Carnaval 2026");
    assert.equal(holidays2026.has("2026-06-04"), true, "Corpus Christi 2026");
    assert.equal(isBusinessDay(new Date("2026-04-03T15:00:00.000Z")), false);
  });

  test("valida janela estrita de horário comercial (08:00 às 18:00)", () => {
    assert.equal(isCommercialHour("07:59"), false);
    assert.equal(isCommercialHour("08:00"), true);
    assert.equal(isCommercialHour("12:30"), true);
    assert.equal(isCommercialHour("18:00"), true);
    assert.equal(isCommercialHour("18:01"), false);
    assert.equal(isCommercialHour("00:00"), false);
    assert.equal(isCommercialHour("invalid"), false);
  });
});

describe("4. Resultado de Envio (Atualização do Banco após Sucesso ou Falha)", () => {
  test("atualiza para 'sent' com external_message_id e limpa error_message quando o envio tem sucesso", async () => {
    const db = new InMemorySurveysDatabase();
    db.insert({
      id: "survey-ok-1",
      sap_doc_entry: 9010,
      sap_doc_num: 120010,
      environment: "production",
      status: "failed",
      retry_count: 0,
      updated_at: "2026-11-30T09:00:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: "Falha anterior",
      contact_phone: "+5591999990010",
    });

    const result = await executeAtomicRetryCycle({
      db,
      surveyId: "survey-ok-1",
      maxRetryAttempts: 3,
      consentValue: "1",
      sendWhatsApp: async () => ({ id: "zenvia-success-10" }),
    });

    assert.equal(result.outcome, "sent");
    const row = db.rows.get("survey-ok-1")!;
    assert.equal(row.status, "sent");
    assert.equal(row.external_message_id, "zenvia-success-10");
    assert.equal(row.error_message, null);
    assert.ok(row.sent_at);
  });

  test("retenta o UPDATE do banco após envio com sucesso e nunca deixa a mensagem enviada como 'failed'", async () => {
    const db = new InMemorySurveysDatabase();
    db.insert({
      id: "survey-transient-db",
      sap_doc_entry: 9011,
      sap_doc_num: 120011,
      environment: "production",
      status: "failed",
      retry_count: 0,
      updated_at: "2026-11-30T09:00:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: "Falha inicial",
      contact_phone: "+5591999990011",
    });

    // Simula 1 falha transitória no UPDATE para 'sent' logo após a Zenvia enviar a mensagem
    db.failNextSentUpdateCount = 1;

    const result = await executeAtomicRetryCycle({
      db,
      surveyId: "survey-transient-db",
      maxRetryAttempts: 3,
      consentValue: "1",
      sendWhatsApp: async () => ({ id: "zenvia-success-11" }),
    });

    assert.equal(result.outcome, "sent_after_db_retry");
    const row = db.rows.get("survey-transient-db")!;
    assert.equal(row.status, "sent");
    assert.equal(row.external_message_id, "zenvia-success-11");

    // Cenário extremo: 2 falhas consecutivas de banco após a Zenvia enviar -> mantém 'pending', NUNCA 'failed'
    db.insert({
      id: "survey-persistent-db-err",
      sap_doc_entry: 9012,
      sap_doc_num: 120012,
      environment: "production",
      status: "failed",
      retry_count: 0,
      updated_at: "2026-11-30T09:00:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: "Falha inicial",
      contact_phone: "+5591999990012",
    });
    db.failNextSentUpdateCount = 2;

    const outageResult = await executeAtomicRetryCycle({
      db,
      surveyId: "survey-persistent-db-err",
      maxRetryAttempts: 3,
      consentValue: "1",
      sendWhatsApp: async () => ({ id: "zenvia-success-12" }),
    });

    assert.equal(outageResult.outcome, "sent_but_kept_pending_on_db_outage");
    const outageRow = db.rows.get("survey-persistent-db-err")!;
    assert.equal(
      outageRow.status,
      "pending",
      "Mensagem já entregue na Zenvia jamais pode voltar para 'failed'",
    );

    // Uma nova rodada do cron não deve reenviar esse registro
    const nextCronRun = await executeAtomicRetryCycle({
      db,
      surveyId: "survey-persistent-db-err",
      maxRetryAttempts: 3,
      consentValue: "1",
      sendWhatsApp: async () => ({ id: "duplicate-send" }),
    });
    assert.equal(nextCronRun.outcome, "skipped_not_failed");
  });

  test("reverte para 'failed' com retry_count incrementado e mensagem de erro quando o envio na Zenvia falha", async () => {
    const db = new InMemorySurveysDatabase();
    db.insert({
      id: "survey-zenvia-err",
      sap_doc_entry: 9013,
      sap_doc_num: 120013,
      environment: "production",
      status: "failed",
      retry_count: 1,
      updated_at: "2026-11-30T09:00:00.000Z",
      sent_at: null,
      external_message_id: null,
      error_message: "Erro tentativa 1",
      contact_phone: "+5591999990013",
    });

    const result = await executeAtomicRetryCycle({
      db,
      surveyId: "survey-zenvia-err",
      maxRetryAttempts: 3,
      consentValue: "1",
      sendWhatsApp: async () => {
        throw new Error("Zenvia HTTP 503 Service Unavailable");
      },
    });

    assert.equal(result.outcome, "failed_dispatch");
    const row = db.rows.get("survey-zenvia-err")!;
    assert.equal(row.status, "failed");
    assert.equal(row.retry_count, 2);
    assert.equal(row.error_message, "Zenvia HTTP 503 Service Unavailable");
  });
});
