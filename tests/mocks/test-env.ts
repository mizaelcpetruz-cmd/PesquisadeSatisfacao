/**
 * In-memory test doubles for Supabase, Zenvia, and SMTP, plus a configurable SAP Service Layer
 * HTTP interceptor so tests exercise the real service classes (`SurveyProcessorService`,
 * `RelationshipProcessorService`, `SurveyRetryService`, `ConnectionCheckService`, `acesso.ts`,
 * and `sap-client.server.ts`).
 */
import crypto from "node:crypto";

export interface SentWhatsAppCall {
  kind: "text" | "template" | "buttons";
  to: string;
  text?: string;
  buttons?: Array<{ id: string; title: string }>;
  templateId?: string;
  fields?: Record<string, string>;
}

export interface SentEmailCall {
  to: string;
  subject: string;
  html: string;
}

class InMemorySupabaseMock {
  tables: Record<string, Array<Record<string, any>>> = {
    app_settings: [],
    schedules: [],
    message_templates: [],
    surveys: [],
    system_logs: [],
    profiles: [],
    campaign_click_events: [],
    webhook_events: [],
  };

  reset() {
    this.tables = {
      app_settings: [
        {
          id: 1,
          current_environment: "production",
          retry_interval_hours: 24,
          max_retry_attempts: 3,
          blocked_subgroups: [],
          winback_enabled: true,
          inactivity_days_threshold: 120,
          winback_cooldown_days: 30,
          winback_min_historical_orders: 1,
          company_anniversary_field: "U_DataFundacao",
          auto_dispatch_paused: false,
          max_dispatches_per_run: null,
          retry_window_birthday_same_day: true,
          retry_window_winback_hours: 48,
          retry_window_campaigns_hours: 48,
          pending_stale_minutes: 30,
          last_connection_check_at: null,
          last_connection_check_status: null,
          last_sap_ok: null,
          last_zenvia_ok: null,
          last_smtp_ok: null,
          last_connection_state: null,
          retry_locked_until: null,
          retry_locked_by: null,
        },
      ],
      schedules: [],
      message_templates: [],
      surveys: [],
      system_logs: [],
      profiles: [{ id: "admin-1", email: "supervisor@example.com", user_roles: [{ role: "admin" }] }],
      campaign_click_events: [],
      webhook_events: [],
    };
  }

  checkUniqueConstraints(table: string, candidate: Record<string, any>, ignoreId?: string) {
    if (table !== "surveys") return;
    const activeStatuses = new Set(["pending", "sent", "sent_email", "answered"]);

    for (const row of this.tables.surveys) {
      if (ignoreId && row.id === ignoreId) continue;

      // 1. surveys_active_doc_entry_env_uidx
      if (
        candidate.sap_doc_entry != null &&
        row.sap_doc_entry === candidate.sap_doc_entry &&
        row.environment === candidate.environment &&
        activeStatuses.has(candidate.status) &&
        activeStatuses.has(row.status)
      ) {
        const err: any = new Error(
          'duplicate key value violates unique constraint "surveys_active_doc_entry_env_uidx"',
        );
        err.code = "23505";
        throw err;
      }

      // 2. surveys_relationship_dispatch_uidx
      const candidateCat = candidate.dispatch_category || "nps";
      const rowCat = row.dispatch_category || "nps";
      if (
        candidate.schedule_id != null &&
        candidate.dispatch_date != null &&
        candidateCat !== "nps" &&
        rowCat !== "nps" &&
        row.schedule_id === candidate.schedule_id &&
        row.card_code === candidate.card_code &&
        row.dispatch_date === candidate.dispatch_date &&
        row.environment === candidate.environment
      ) {
        const err: any = new Error(
          'duplicate key value violates unique constraint "surveys_relationship_dispatch_uidx"',
        );
        err.code = "23505";
        throw err;
      }
    }
  }

  from(table: string) {
    if (!this.tables[table]) {
      this.tables[table] = [];
    }
    const db = this;

    class QueryBuilder {
      op: "select" | "insert" | "update" | "delete" = "select";
      selectCols = "*";
      payload: any = null;
      filters: Array<(row: Record<string, any>) => boolean> = [];
      sortFn: ((a: Record<string, any>, b: Record<string, any>) => number) | null = null;
      limitCount: number | null = null;
      expectSingle = false;
      expectMaybeSingle = false;
      returnSelect = false;

      select(cols = "*") {
        if (this.op === "insert" || this.op === "update") {
          this.returnSelect = true;
        } else {
          this.op = "select";
        }
        this.selectCols = cols;
        return this;
      }

      insert(values: any) {
        this.op = "insert";
        this.payload = Array.isArray(values) ? values : [values];
        return this;
      }

      update(values: any) {
        this.op = "update";
        this.payload = values;
        return this;
      }

      delete() {
        this.op = "delete";
        return this;
      }

      eq(col: string, val: any) {
        if (col === "user_roles.role") {
          this.filters.push(
            (r) => Array.isArray(r.user_roles) && r.user_roles.some((ur: any) => ur.role === val),
          );
          return this;
        }
        this.filters.push((r) => r[col] === val);
        return this;
      }

      neq(col: string, val: any) {
        this.filters.push((r) => r[col] !== val);
        return this;
      }

      in(col: string, vals: any[]) {
        this.filters.push((r) => vals.includes(r[col]));
        return this;
      }

      lt(col: string, val: any) {
        this.filters.push((r) => r[col] != null && r[col] < val);
        return this;
      }

      lte(col: string, val: any) {
        this.filters.push((r) => r[col] != null && r[col] <= val);
        return this;
      }

      gte(col: string, val: any) {
        this.filters.push((r) => r[col] != null && r[col] >= val);
        return this;
      }

      ilike(col: string, pattern: string) {
        const clean = pattern.replace(/%/g, "").toLowerCase();
        this.filters.push((r) => String(r[col] || "").toLowerCase().includes(clean));
        return this;
      }

      or(expr: string) {
        // Supports PostgREST expressions like: `locked_until.is.null,locked_until.lt.2026-11-30T12:00:00.000Z`
        const parts = expr.split(",");
        this.filters.push((row) => {
          return parts.some((part) => {
            const isNullMatch = part.match(/^([a-zA-Z0-9_]+)\.is\.null$/);
            if (isNullMatch) {
              const col = isNullMatch[1];
              return row[col] === null || row[col] === undefined;
            }
            const ltMatch = part.match(/^([a-zA-Z0-9_]+)\.lt\.(.+)$/);
            if (ltMatch) {
              const col = ltMatch[1];
              const threshold = ltMatch[2];
              return row[col] != null && String(row[col]) < threshold;
            }
            return false;
          });
        });
        return this;
      }

      order(col: string, opts?: { ascending?: boolean }) {
        const asc = opts?.ascending ?? true;
        this.sortFn = (a, b) => {
          const va = a[col] ?? "";
          const vb = b[col] ?? "";
          if (va < vb) return asc ? -1 : 1;
          if (va > vb) return asc ? 1 : -1;
          return 0;
        };
        return this;
      }

      limit(n: number) {
        this.limitCount = n;
        return this;
      }

      single() {
        this.expectSingle = true;
        return this;
      }

      maybeSingle() {
        this.expectMaybeSingle = true;
        return this;
      }

      private attachRelations(row: Record<string, any>) {
        const copy = { ...row };
        if (
          (table === "schedules" || table === "surveys") &&
          this.selectCols.includes("message_templates")
        ) {
          const tpl = db.tables.message_templates.find((t) => t.id === copy.template_id) || null;
          copy.message_templates = tpl ? { ...tpl } : null;
        }
        return copy;
      }

      private execute(): { data: any; error: any } {
        try {
          const rows = db.tables[table];

          if (this.op === "insert") {
            const inserted: Array<Record<string, any>> = [];
            for (const item of this.payload) {
              const newRow: Record<string, any> = {
                id: item.id ?? crypto.randomUUID(),
                created_at: item.created_at ?? new Date().toISOString(),
                updated_at: item.updated_at ?? new Date().toISOString(),
                retry_count: item.retry_count ?? 0,
                ...item,
              };
              db.checkUniqueConstraints(table, newRow);
              rows.push(newRow);
              inserted.push(this.attachRelations(newRow));
            }
            if (this.expectSingle || this.expectMaybeSingle) {
              return { data: inserted[0] ?? null, error: null };
            }
            return { data: inserted, error: null };
          }

          const matched = rows.filter((r) => this.filters.every((fn) => fn(r)));

          if (this.op === "update") {
            const updated: Array<Record<string, any>> = [];
            for (const target of matched) {
              const candidate = { ...target, ...this.payload };
              db.checkUniqueConstraints(table, candidate, target.id);
              Object.assign(target, candidate);
              updated.push(this.attachRelations(target));
            }
            if (this.expectSingle) {
              if (updated.length === 0) {
                return { data: null, error: { code: "PGRST116", message: "No rows updated" } };
              }
              return { data: updated[0], error: null };
            }
            if (this.expectMaybeSingle) {
              return { data: updated[0] ?? null, error: null };
            }
            return { data: updated, error: null };
          }

          if (this.op === "delete") {
            db.tables[table] = rows.filter((r) => !matched.includes(r));
            return { data: matched, error: null };
          }

          // SELECT
          let result = matched.map((r) => this.attachRelations(r));
          if (this.sortFn) {
            result.sort(this.sortFn);
          }
          if (this.limitCount !== null) {
            result = result.slice(0, this.limitCount);
          }
          if (this.expectSingle) {
            if (result.length === 0) {
              return { data: null, error: { code: "PGRST116", message: "Row not found" } };
            }
            return { data: result[0], error: null };
          }
          if (this.expectMaybeSingle) {
            return { data: result[0] ?? null, error: null };
          }
          return { data: result, error: null };
        } catch (err: any) {
          return {
            data: null,
            error: {
              code: err.code || "ERROR",
              message: err.message || String(err),
            },
          };
        }
      }

      then<TResult1 = any, TResult2 = never>(
        onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        // Execute synchronously at promise creation/resolution time so atomic UPDATEs are truly atomic!
        const res = this.execute();
        return Promise.resolve(res).then(onfulfilled, onrejected);
      }
    }

    return new QueryBuilder();
  }
}

export const mockSupabase = new InMemorySupabaseMock();
mockSupabase.reset();

export const supabaseAdmin = mockSupabase;

// Zenvia mock state & real template helpers
export const zenviaState = {
  connectionOk: true,
  connectionMessage: "Zenvia conectada",
  shouldFailSend: false,
  failMessage: "Zenvia HTTP 503",
  sendDelayMs: 0,
  sentCalls: [] as SentWhatsAppCall[],
  reset() {
    this.connectionOk = true;
    this.connectionMessage = "Zenvia conectada";
    this.shouldFailSend = false;
    this.failMessage = "Zenvia HTTP 503";
    this.sendDelayMs = 0;
    this.sentCalls = [];
  },
};

export async function testZenviaConnection() {
  return { ok: zenviaState.connectionOk, message: zenviaState.connectionMessage };
}

export async function sendWhatsAppText(params: { to: string; text: string }) {
  if (zenviaState.sendDelayMs > 0) {
    await new Promise((r) => setTimeout(r, zenviaState.sendDelayMs));
  }
  if (zenviaState.shouldFailSend) {
    throw new Error(zenviaState.failMessage);
  }
  zenviaState.sentCalls.push({ kind: "text", to: params.to, text: params.text });
  return { id: `zenvia-msg-${zenviaState.sentCalls.length}` };
}

export async function sendWhatsAppButtons(params: {
  to: string;
  body: string;
  buttons: Array<{ id: string; title: string }>;
}) {
  if (zenviaState.sendDelayMs > 0) {
    await new Promise((r) => setTimeout(r, zenviaState.sendDelayMs));
  }
  if (zenviaState.shouldFailSend) {
    throw new Error(zenviaState.failMessage);
  }
  zenviaState.sentCalls.push({
    kind: "buttons",
    to: params.to,
    text: params.body,
    buttons: params.buttons,
  });
  return { id: `zenvia-btn-${zenviaState.sentCalls.length}` };
}

export async function sendWhatsAppTemplate(params: {
  to: string;
  templateId: string;
  fields: Record<string, string>;
}) {
  if (zenviaState.sendDelayMs > 0) {
    await new Promise((r) => setTimeout(r, zenviaState.sendDelayMs));
  }
  if (zenviaState.shouldFailSend) {
    throw new Error(zenviaState.failMessage);
  }
  zenviaState.sentCalls.push({
    kind: "template",
    to: params.to,
    templateId: params.templateId,
    fields: params.fields,
  });
  return { id: `zenvia-tpl-${zenviaState.sentCalls.length}` };
}

export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const k = key.toLowerCase();
    return vars[k] !== undefined ? vars[k] : "";
  });
}

export function buildTemplateVariables(params: {
  contactName?: string | null;
  cardName?: string | null;
  docNum?: string | number | null;
  formattedDate?: string | null;
  salespersonName?: string | null;
  surveyId?: string | null;
  baseUrl?: string | null;
  campaignMessage?: string | null;
}): Record<string, string> {
  const nome = (params.contactName || params.cardName || "Cliente").trim();
  const cliente = (params.cardName || params.contactName || "Cliente").trim();
  const numero_nf = params.docNum != null ? String(params.docNum) : "";
  const data = params.formattedDate || "";
  const vendedor = params.salespersonName || "";
  const link_interacao =
    params.surveyId && params.baseUrl
      ? `${params.baseUrl.replace(/\/+$/, "")}/api/public/campanha/acesso?id=${params.surveyId}`
      : "";

  const sanitizedCampaignMessage = params.campaignMessage
    ? params.campaignMessage.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim()
    : "";

  return {
    nome,
    nome_contato: (params.contactName || params.cardName || "Fornecedor").trim(),
    cliente,
    fornecedor: cliente,
    numero_nf,
    numero_pedido: numero_nf,
    data,
    vendedor,
    link_interacao,
    ...(sanitizedCampaignMessage ? { mensagem: sanitizedCampaignMessage } : {}),
  };
}

// SMTP Email mock state
export const emailState = {
  connectionOk: true,
  connectionMessage: "SMTP conectado",
  sentEmails: [] as SentEmailCall[],
  reset() {
    this.connectionOk = true;
    this.connectionMessage = "SMTP conectado";
    this.sentEmails = [];
  },
};

export async function testSmtpConnection() {
  return { ok: emailState.connectionOk, message: emailState.connectionMessage };
}

export async function sendEmail(params: { to: string; subject: string; html: string }) {
  emailState.sentEmails.push(params);
  return { ok: true };
}

// Rate limiter mock
export async function checkSharedRateLimit() {
  return true;
}

export function getClientIp() {
  return "127.0.0.1";
}
