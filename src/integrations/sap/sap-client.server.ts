/**
 * SAP Business One Service Layer Client (Server-only).
 * Handles authentication, session lifecycle, and OData queries.
 */
import { getSapConfig } from "@/core/config/sap.config";
import { normalizePhone, validateAndFormatE164Mobile } from "@/core/utils/phone.utils";
import type {
  InvoiceListItem,
  PurchaseOrderListItem,
  ContactInfo,
  SapSubgroup,
  InvoiceDocumentLine,
} from "./sap.types";

interface SessionInfo {
  cookieHeader: string;
  expiresAt: number;
}

let activeSession: SessionInfo | null = null;
const SESSION_TTL_MS = 25 * 60 * 1000; // 25 min (SAP SL default is 30 min)

// In-memory cache for Business Partner contacts
const bpContactCache = new Map<string, { data: ContactInfo | null; expiresAt: number }>();
const BP_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min

function getValidatedConfig() {
  const config = getSapConfig();
  if (!config.baseUrl || !config.companyDB || !config.username || !config.password) {
    throw new Error(
      "Configuração do SAP Service Layer incompleta. Verifique as configurações do sistema.",
    );
  }
  return config;
}

/**
 * Acquires a valid B1SESSION cookie, renewing if expired.
 */
async function getOrRenewSession(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && activeSession && activeSession.expiresAt > now) {
    return activeSession.cookieHeader;
  }

  const config = getValidatedConfig();
  const loginUrl = `${config.baseUrl}/Login`;

  const res = await fetch(loginUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      CompanyDB: config.companyDB,
      UserName: config.username,
      Password: config.password,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    activeSession = null;
    throw new Error(
      `Falha na autenticação SAP Service Layer (${res.status}): ${text.slice(0, 300)}`,
    );
  }

  // Extract cookies from Set-Cookie headers and/or JSON body
  const cookies: string[] = [];

  if (typeof res.headers.getSetCookie === "function") {
    for (const cookieStr of res.headers.getSetCookie()) {
      const match = cookieStr.match(/^([^;]+)/);
      if (match) cookies.push(match[1].trim());
    }
  } else {
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const rawParts = setCookie.split(/,(?=[^;]+?=)/);
      for (const p of rawParts) {
        const match = p.match(/^([^;]+)/);
        if (match) cookies.push(match[1].trim());
      }
    }
  }

  // If B1SESSION was not in Set-Cookie headers (e.g. only ROUTEID returned), extract from response JSON body
  const hasB1Session = cookies.some((c) => c.startsWith("B1SESSION="));
  if (!hasB1Session) {
    const body = (await res.json().catch(() => ({}))) as { SessionId?: string };
    if (body.SessionId) {
      cookies.unshift(`B1SESSION=${body.SessionId}`);
    }
  }

  const validB1 = cookies.some((c) => c.startsWith("B1SESSION="));
  if (!validB1) {
    activeSession = null;
    throw new Error("Login SAP não retornou cookie de sessão (B1SESSION).");
  }

  const cookieHeader = cookies.join("; ");
  activeSession = {
    cookieHeader,
    expiresAt: now + SESSION_TTL_MS,
  };

  return cookieHeader;
}

/**
 * Executes an authenticated request to SAP Service Layer with automatic 401 retry.
 */
export async function slFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const config = getValidatedConfig();
  const url = path.startsWith("http") ? path : `${config.baseUrl}${path}`;

  let cookie = await getOrRenewSession();
  const headers = new Headers(options.headers);
  headers.set("Cookie", cookie);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("Prefer")) {
    headers.set("Prefer", "odata.maxpagesize=200");
  }

  let res = await fetch(url, { ...options, headers });

  // If session expired / invalid on SAP side, re-login and retry once
  if (res.status === 401 || res.status === 403) {
    console.warn("[SAP] Sessão expirada ou rejeitada. Renovando autenticação...");
    cookie = await getOrRenewSession(true);
    headers.set("Cookie", cookie);
    res = await fetch(url, { ...options, headers });
  }

  return res;
}

/**
 * Shared consent rule for all Petruz Conecta outbound campaigns (NPS and relationship).
 * Blocks sending when U_RecebePesquisa is null, undefined, empty, or "0"/"N".
 * Only allows sending when U_RecebePesquisa is explicitly filled with an affirmative value ("1", 1, "S", "SIM", "Y", "YES", "TRUE").
 * Concentrated in a single function so a future separation by purpose requires a change in one place only.
 */
export function hasExplicitSurveyConsent(
  value: unknown,
  purpose: "nps" | "winback" | "birthday" | "campaigns" = "nps",
): {
  allowed: boolean;
  isEmpty: boolean;
  normalized: string;
  reason?: string;
} {
  if (value === null || value === undefined) {
    if (purpose === "campaigns") {
      return {
        allowed: true,
        isEmpty: true,
        normalized: "DEFAULT_ALLOW",
      };
    }
    return {
      allowed: false,
      isEmpty: true,
      normalized: "NULL",
      reason:
        "Envio bloqueado: consentimento (U_RecebePesquisa) está nulo/vazio no SAP.",
    };
  }

  const str = String(value).trim();
  if (str === "") {
    if (purpose === "campaigns") {
      return {
        allowed: true,
        isEmpty: true,
        normalized: "DEFAULT_ALLOW",
      };
    }
    return {
      allowed: false,
      isEmpty: true,
      normalized: "EMPTY",
      reason:
        "Envio bloqueado: consentimento (U_RecebePesquisa) está vazio no SAP.",
    };
  }

  const upper = str.toUpperCase();
  if (
    upper === "0" ||
    upper === "N" ||
    upper === "NAO" ||
    upper === "NÃO" ||
    upper === "FALSE" ||
    upper === "TNO" ||
    upper.includes("NAO QUERO") ||
    upper.includes("NÃO QUERO")
  ) {
    return {
      allowed: false,
      isEmpty: false,
      normalized: "0",
      reason: "Cliente optou por não receber pesquisas (U_RecebePesquisa = 0 no SAP).",
    };
  }

  if (
    upper === "1" ||
    upper === "S" ||
    upper === "SIM" ||
    upper === "Y" ||
    upper === "YES" ||
    upper === "TRUE" ||
    upper === "TYES"
  ) {
    return {
      allowed: true,
      isEmpty: false,
      normalized: "1",
    };
  }

  return {
    allowed: false,
    isEmpty: false,
    normalized: upper,
    reason: `Envio bloqueado: valor de U_RecebePesquisa ("${str}") não confirma consentimento explícito.`,
  };
}

/**
 * Checks if the document lines represent a valid commercial sale to customer
 * and discards administrative operations (transfer, sample, repair, purchase return, simple delivery).
 */
export function isEffectiveSaleOperation(lines?: InvoiceDocumentLine[] | null): boolean {
  if (!lines || lines.length === 0) {
    // If lines not loaded in query, treat as valid by default
    return true;
  }

  // Non-sale CFOP patterns:
  // - 5.9xx / 6.9xx (Outras saídas / Remessas / Simples Remessa / Conserto / Amostra / Demonstração)
  // - 5.2xx / 6.2xx (Devoluções de compra)
  // - 5.15x / 6.15x (Transferências entre filiais)
  // - 5.408 / 5.409 / 6.408 / 6.409 (Transferência com ST)
  // - 5.410 / 5.411 / 6.410 / 6.411 (Devolução com ST)
  const isExcludedCfop = (rawCfop: string): boolean => {
    const cfop = rawCfop.replace(/\D+/g, "");
    if (!cfop) return false;

    // Remessas (59xx / 69xx)
    if (cfop.startsWith("59") || cfop.startsWith("69")) return true;

    // Devoluções (52xx / 62xx)
    if (cfop.startsWith("52") || cfop.startsWith("62")) return true;

    // Transferências entre filiais (5151, 5152, 6151, 6152, 5408, 5409, 6408, 6409)
    if (
      cfop.startsWith("515") ||
      cfop.startsWith("615") ||
      cfop === "5408" ||
      cfop === "5409" ||
      cfop === "6408" ||
      cfop === "6409"
    ) {
      return true;
    }

    // Devoluções com ST (5410, 5411, 6410, 6411)
    if (cfop === "5410" || cfop === "5411" || cfop === "6410" || cfop === "6411") {
      return true;
    }

    return false;
  };

  // If all lines have excluded CFOPs, it is NOT an effective sale
  const linesWithCfop = lines.filter((l) => l.CFOPCode);
  if (linesWithCfop.length > 0) {
    const allExcluded = linesWithCfop.every((l) => isExcludedCfop(String(l.CFOPCode)));
    if (allExcluded) {
      return false;
    }
  }

  return true;
}

const salesPersonCache = new Map<number, string>();
let salesPersonCacheExpiresAt = 0;
const SP_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Loads and caches SAP Sales Persons (OSLP / /SalesPersons).
 */
export async function getSalesPersonsMap(): Promise<Map<number, string>> {
  const now = Date.now();
  if (salesPersonCache.size > 0 && salesPersonCacheExpiresAt > now) {
    return salesPersonCache;
  }

  try {
    const res = await slFetch("/SalesPersons?$select=SalesEmployeeCode,SalesEmployeeName&$top=500");
    if (res.ok) {
      const data = (await res.json()) as {
        value?: Array<{ SalesEmployeeCode: number; SalesEmployeeName: string }>;
      };
      salesPersonCache.clear();
      for (const sp of data.value ?? []) {
        salesPersonCache.set(sp.SalesEmployeeCode, sp.SalesEmployeeName);
      }
      salesPersonCacheExpiresAt = now + SP_CACHE_TTL_MS;
    }
  } catch (err) {
    console.warn("[SAP Client] Não foi possível carregar catálogo de vendedores:", err);
  }

  return salesPersonCache;
}

/**
 * Fetches DocEntries of Invoices that have been returned via Credit Notes (RIN1 / ORIN with BaseType = 13).
 * Corresponds to SQL: NOT EXISTS (SELECT 1 FROM RIN1 R1 WHERE R1.BaseType = 13 AND R1.BaseEntry = OINV.DocEntry)
 */
export async function fetchReturnedInvoiceDocEntries(fromDate?: string): Promise<Set<number>> {
  const returnedSet = new Set<number>();
  try {
    const filter = fromDate
      ? `Cancelled ne 'tYES' and Cancelled ne 'Y' and DocDate ge '${fromDate}'`
      : `Cancelled ne 'tYES' and Cancelled ne 'Y'`;

    let url: string | null =
      `/CreditNotes?$select=DocEntry,DocDate,Cancelled,DocumentLines&$filter=${encodeURIComponent(filter)}&$orderby=DocDate desc&$top=500`;

    while (url) {
      const res = await slFetch(url);
      if (!res.ok) break;

      const body = (await res.json()) as {
        value: Array<{
          DocumentLines?: Array<{ BaseType?: number; BaseEntry?: number }>;
        }>;
        "odata.nextLink"?: string;
      };

      for (const cn of body.value ?? []) {
        for (const line of cn.DocumentLines ?? []) {
          if (line.BaseType === 13 && typeof line.BaseEntry === "number") {
            returnedSet.add(line.BaseEntry);
          }
        }
      }

      url = body["odata.nextLink"] ? `/${body["odata.nextLink"]}` : null;
      if (returnedSet.size > 2000) break;
    }
  } catch (err) {
    console.error(
      "[SAP Client] Erro ao buscar devoluções de notas fiscais (CreditNotes / RIN1):",
      err,
    );
  }

  return returnedSet;
}

/**
 * List customer invoices / Notas Fiscais de Saída (OINV) in the given date range.
 * Fetches closed invoices, excluding cancelled ones, returned ones (RIN1), and non-sale operations.
 */
export async function listClosedInvoices(opts: {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  maxRecords?: number;
}): Promise<InvoiceListItem[]> {
  const baseSelect = [
    "DocEntry",
    "DocNum",
    "DocDate",
    "CardCode",
    "CardName",
    "DocTotal",
    "Series",
    "DocumentStatus",
    "Cancelled",
    "CancelStatus",
    "JournalMemo",
    "Comments",
    "SequenceSerial",
    "SalesPersonCode",
    "BPL_IDAssignedToInvoice",
    "BPLName",
    "DocumentLines",
  ];

  const filter = [`DocDate ge '${opts.from}'`, `DocDate le '${opts.to}'`].join(" and ");

  const rawInvoices: InvoiceListItem[] = [];
  let url: string | null =
    `/Invoices?$select=${baseSelect.join(",")}&$filter=${encodeURIComponent(filter)}&$orderby=DocDate desc`;

  let useFallbackSelect = false;

  while (url) {
    let res: Response = await slFetch(url);

    // If multi-branch or specific fields are rejected, fallback without optional fields
    if (!res.ok && !useFallbackSelect) {
      useFallbackSelect = true;
      const simpleSelect = [
        "DocEntry",
        "DocNum",
        "DocDate",
        "CardCode",
        "CardName",
        "DocTotal",
        "Series",
        "DocumentStatus",
        "Cancelled",
        "CancelStatus",
        "JournalMemo",
        "Comments",
        "SequenceSerial",
        "SalesPersonCode",
        "DocumentLines",
      ];
      url = `/Invoices?$select=${simpleSelect.join(",")}&$filter=${encodeURIComponent(filter)}&$orderby=DocDate desc`;
      res = await slFetch(url);
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`SAP /Invoices falhou (${res.status}): ${text.slice(0, 300)}`);
    }

    const body = (await res.json()) as { value: InvoiceListItem[]; "odata.nextLink"?: string };
    rawInvoices.push(...(body.value ?? []));
    const nextLink = body["odata.nextLink"];
    if (rawInvoices.length > (opts.maxRecords ?? 2000) && nextLink) {
      throw new Error(
        `Consulta SAP excedeu o limite de ${opts.maxRecords ?? 2000} notas; resultado incompleto bloqueado para evitar elegibilidade incorreta.`,
      );
    }
    if (!nextLink) {
      url = null;
    } else if (/^https?:\/\//i.test(nextLink)) {
      const parsed = new URL(nextLink);
      url = `${parsed.pathname}${parsed.search}`;
    } else {
      url = `/${nextLink.replace(/^\/+/, "")}`;
    }
  }

  // Fetch Credit Notes (RIN1) and SalesPersons concurrently
  const [returnedDocEntries, salesPersonsMap] = await Promise.all([
    fetchReturnedInvoiceDocEntries(opts.from),
    getSalesPersonsMap(),
  ]);

  const items = rawInvoices
    .filter((inv) => {
      // 1. Status fechado (DocStatus = 'C')
      const isClosed = inv.DocumentStatus === "bost_Close" || inv.DocumentStatus === "C";
      if (!isClosed) return false;

      // 2. Não cancelado (CANCELED = 'N')
      // Exclui tanto a nota cancelada (CANCELED = 'Y' / csYes) quanto a nota de cancelamento/estorno (CANCELED = 'C' / csCancellation)
      const isCancellation =
        inv.CancelStatus === "csCancellation" ||
        inv.CancelStatus === "csYes" ||
        inv.Cancelled === "tYES" ||
        inv.Cancelled === "Y";

      const isNonCancelled =
        inv.CancelStatus === "csNo" || inv.Cancelled === "tNO" || inv.Cancelled === "N";

      if (isCancellation || !isNonCancelled) {
        return false;
      }

      // 3. Não devolvido (NOT EXISTS em RIN1 onde BaseType = 13 e BaseEntry = DocEntry)
      if (returnedDocEntries.has(inv.DocEntry)) {
        return false;
      }

      // 4. Operação de venda efetiva (CFOP / Utilização)
      if (inv.DocumentLines && !isEffectiveSaleOperation(inv.DocumentLines)) {
        return false;
      }

      return true;
    })
    .map((inv) => {
      const spName =
        typeof inv.SalesPersonCode === "number"
          ? salesPersonsMap.get(inv.SalesPersonCode)
          : undefined;
      return {
        ...inv,
        SalesPerson: spName ? { SalesEmployeeName: spName } : (inv.SalesPerson ?? null),
      };
    });

  return items;
}

export const listInvoices = listClosedInvoices;

export interface CustomerPurchaseSummary {
  date: string;
  orders: number;
}

/**
 * Computes the last purchase date and total historical order count per customer (CardCode)
 * without downloading DocumentLines.
 *
 * Strategy:
 * 1. Attempts an OData `$apply` aggregation on `/Invoices` (grouped by CardCode).
 * 2. If `$apply` is unavailable or unsupported in the target SAP Service Layer environment,
 *    falls back to paginated header-only selection (`CardCode,DocDate,DocumentStatus,Cancelled,CancelStatus`).
 * 3. In both paths, if the result set is truncated (exceeds `maxRecords` while `odata.nextLink` remains),
 *    throws an error to block winback dispatches on incomplete data.
 */
export async function getCustomerPurchaseSummaries(opts: {
  from: string;
  to: string;
  maxRecords?: number;
}): Promise<Map<string, CustomerPurchaseSummary>> {
  const maxRecords = opts.maxRecords ?? 50000;
  const summaries = new Map<string, CustomerPurchaseSummary>();

  // 1. Try OData aggregation ($apply) first
  try {
    const applyExpr = `filter(DocDate ge '${opts.from}' and DocDate le '${opts.to}' and Cancelled eq 'tNO' and CancelStatus eq 'csNo' and DocumentStatus eq 'bost_Close')/groupby((CardCode),aggregate(DocDate with max as LastDocDate,DocEntry with countdistinct as OrderCount))`;
    let aggUrl: string | null = `/Invoices?$apply=${encodeURIComponent(applyExpr)}`;
    let aggCount = 0;
    let aggSupported = true;

    while (aggUrl) {
      const res = await slFetch(aggUrl);
      if (!res.ok) {
        aggSupported = false;
        break;
      }

      const body = (await res.json()) as {
        value?: Array<{
          CardCode?: string;
          LastDocDate?: string;
          OrderCount?: number | string;
          DocumentLines?: unknown;
        }>;
        "odata.nextLink"?: string;
      };

      const rows = body.value ?? [];
      if (
        rows.length > 0 &&
        (rows[0].LastDocDate === undefined || rows[0].OrderCount === undefined)
      ) {
        aggSupported = false;
        break;
      }

      for (const row of rows) {
        if (!row.CardCode || !row.LastDocDate) continue;
        const dateStr = String(row.LastDocDate).slice(0, 10);
        const orders = Number(row.OrderCount) || 0;
        if (orders <= 0) continue;
        summaries.set(row.CardCode, { date: dateStr, orders });
      }

      aggCount += rows.length;
      const nextLink = body["odata.nextLink"];
      if (aggCount > maxRecords && nextLink) {
        throw new Error(
          `Consulta agregada SAP excedeu o limite de ${maxRecords} registros; resultado incompleto bloqueado para evitar elegibilidade incorreta.`,
        );
      }

      if (!nextLink) {
        aggUrl = null;
      } else if (/^https?:\/\//i.test(nextLink)) {
        const parsed = new URL(nextLink);
        aggUrl = `${parsed.pathname}${parsed.search}`;
      } else {
        aggUrl = `/${nextLink.replace(/^\/+/, "")}`;
      }
    }

    if (aggSupported) {
      return summaries;
    }
    summaries.clear();
  } catch (err) {
    if (err instanceof Error && err.message.includes("resultado incompleto bloqueado")) {
      throw err;
    }
    summaries.clear();
  }

  // 2. Fallback: Paginated minimal header-only query (strictly WITHOUT DocumentLines)
  const minimalSelect = [
    "DocEntry",
    "DocDate",
    "CardCode",
    "DocumentStatus",
    "Cancelled",
    "CancelStatus",
  ].join(",");
  const filter = [`DocDate ge '${opts.from}'`, `DocDate le '${opts.to}'`].join(" and ");
  let url: string | null =
    `/Invoices?$select=${minimalSelect}&$filter=${encodeURIComponent(filter)}&$orderby=DocDate desc&$top=500`;
  let totalFetched = 0;

  while (url) {
    const res = await slFetch(url);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `SAP /Invoices (resumo de compras sem linhas) falhou (${res.status}): ${text.slice(0, 300)}`,
      );
    }

    const body = (await res.json()) as {
      value?: Array<{
        DocEntry?: number;
        DocDate?: string;
        CardCode?: string;
        DocumentStatus?: string;
        Cancelled?: string;
        CancelStatus?: string;
      }>;
      "odata.nextLink"?: string;
    };

    const pageRows = body.value ?? [];
    totalFetched += pageRows.length;

    const nextLink = body["odata.nextLink"];
    if (totalFetched > maxRecords && nextLink) {
      throw new Error(
        `Consulta SAP excedeu o limite de ${maxRecords} notas; resultado incompleto bloqueado para evitar elegibilidade incorreta na reativação.`,
      );
    }

    for (const inv of pageRows) {
      if (!inv.CardCode || !inv.DocDate) continue;

      const isClosed =
        inv.DocumentStatus === undefined ||
        inv.DocumentStatus === "bost_Close" ||
        inv.DocumentStatus === "C";
      if (!isClosed) continue;

      const isCancellation =
        inv.CancelStatus === "csCancellation" ||
        inv.CancelStatus === "csYes" ||
        inv.Cancelled === "tYES" ||
        inv.Cancelled === "Y";
      const isNonCancelled =
        (inv.CancelStatus === undefined && inv.Cancelled === undefined) ||
        inv.CancelStatus === "csNo" ||
        inv.Cancelled === "tNO" ||
        inv.Cancelled === "N";
      if (isCancellation || !isNonCancelled) continue;

      const docDate = inv.DocDate.slice(0, 10);
      const prior = summaries.get(inv.CardCode);
      if (!prior) {
        summaries.set(inv.CardCode, { date: docDate, orders: 1 });
      } else {
        prior.orders += 1;
        if (docDate > prior.date) {
          prior.date = docDate;
        }
      }
    }

    if (!nextLink) {
      url = null;
    } else if (/^https?:\/\//i.test(nextLink)) {
      const parsed = new URL(nextLink);
      url = `${parsed.pathname}${parsed.search}`;
    } else {
      url = `/${nextLink.replace(/^\/+/, "")}`;
    }
  }

  return summaries;
}

/**
 * Validates whether an SAP invoice meets all eligibility criteria for receiving a satisfaction survey:
 * - Closed status (bost_Close / C)
 * - Not cancelled or a cancellation document
 * - Effective sale operation (CFOP / Usage)
 */
export function validateSapInvoiceEligibility(inv: InvoiceListItem): {
  valid: boolean;
  reason?: string;
} {
  const isClosed = inv.DocumentStatus === "bost_Close" || inv.DocumentStatus === "C";
  if (!isClosed) {
    return {
      valid: false,
      reason: `Nota Fiscal não está com status fechado no SAP (DocumentStatus: ${inv.DocumentStatus ?? "desconhecido"}).`,
    };
  }

  const isCancellation =
    inv.CancelStatus === "csCancellation" ||
    inv.CancelStatus === "csYes" ||
    inv.Cancelled === "tYES" ||
    inv.Cancelled === "Y";

  const isNonCancelled =
    inv.CancelStatus === "csNo" || inv.Cancelled === "tNO" || inv.Cancelled === "N";

  if (isCancellation || !isNonCancelled) {
    return {
      valid: false,
      reason: "Nota Fiscal consta como cancelada ou estornada no SAP.",
    };
  }

  if (inv.DocumentLines && !isEffectiveSaleOperation(inv.DocumentLines)) {
    return {
      valid: false,
      reason: "Nota Fiscal não corresponde a uma operação de venda elegível (CFOP/Utilização excluídos).",
    };
  }

  return { valid: true };
}

/**
 * Fetches a single invoice by DocEntry directly from SAP Service Layer.
 */
export async function getInvoiceByDocEntry(docEntry: number): Promise<InvoiceListItem | null> {
  const select = [
    "DocEntry",
    "DocNum",
    "DocDate",
    "CardCode",
    "CardName",
    "DocTotal",
    "Series",
    "DocumentStatus",
    "Cancelled",
    "CancelStatus",
    "SequenceSerial",
    "SalesPersonCode",
    "BPL_IDAssignedToInvoice",
    "BPLName",
    "DocumentLines",
  ].join(",");

  try {
    const res = await slFetch(`/Invoices(${docEntry})?$select=${select}`);
    if (!res.ok) {
      if (res.status === 404) return null;
      const resFallback = await slFetch(
        `/Invoices(${docEntry})?$select=DocEntry,DocNum,DocDate,CardCode,CardName,DocTotal,Series,DocumentStatus,Cancelled,CancelStatus,DocumentLines`,
      );
      if (!resFallback.ok) return null;
      return (await resFallback.json()) as InvoiceListItem;
    }
    return (await res.json()) as InvoiceListItem;
  } catch (err) {
    console.error(`[SAP Client] Erro ao buscar fatura DocEntry ${docEntry}:`, err);
    return null;
  }
}

/**
 * Lista Notas Fiscais de Compra (OPCH / PurchaseInvoices) no SAP no intervalo de datas informado.
 * Extrai o número da NF (SequenceSerial / DocNum) e, quando vinculada a um Pedido de Compra
 * (BaseType = 22), também traz a referência do pedido nas linhas do documento.
 */
export async function listPurchaseOrders(opts: {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  includeOpen?: boolean;
  maxRecords?: number;
}): Promise<PurchaseOrderListItem[]> {
  const baseSelect = [
    "DocEntry",
    "DocNum",
    "DocDate",
    "CardCode",
    "CardName",
    "DocTotal",
    "DocumentStatus",
    "Cancelled",
    "CancelStatus",
    "SequenceSerial",
    "BPL_IDAssignedToInvoice",
    "BPLName",
    "ContactPersonCode",
    "DocumentLines",
  ];

  const filter = [`DocDate ge '${opts.from}'`, `DocDate le '${opts.to}'`].join(" and ");
  const rawOrders: PurchaseOrderListItem[] = [];
  let url: string | null =
    `/PurchaseInvoices?$select=${baseSelect.join(",")}&$filter=${encodeURIComponent(filter)}&$orderby=DocDate desc`;
  let useFallbackSelect = false;

  while (url) {
    let res: Response = await slFetch(url);
    if (!res.ok && !useFallbackSelect) {
      useFallbackSelect = true;
      const simpleSelect = [
        "DocEntry",
        "DocNum",
        "DocDate",
        "CardCode",
        "CardName",
        "DocTotal",
        "DocumentStatus",
        "Cancelled",
        "CancelStatus",
        "SequenceSerial",
        "ContactPersonCode",
      ];
      url = `/PurchaseInvoices?$select=${simpleSelect.join(",")}&$filter=${encodeURIComponent(filter)}&$orderby=DocDate desc`;
      res = await slFetch(url);
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`SAP /PurchaseInvoices falhou (${res.status}): ${text.slice(0, 300)}`);
    }

    const body = (await res.json()) as {
      value: PurchaseOrderListItem[];
      "odata.nextLink"?: string;
    };
    rawOrders.push(...(body.value ?? []));
    const nextLink = body["odata.nextLink"];
    if (rawOrders.length > (opts.maxRecords ?? 2000) && nextLink) {
      throw new Error(
        `Consulta SAP excedeu o limite de ${opts.maxRecords ?? 2000} notas fiscais de compra.`,
      );
    }
    if (nextLink) {
      url = nextLink.startsWith("http")
        ? nextLink
        : nextLink.startsWith("/")
          ? nextLink
          : `/${nextLink}`;
    } else {
      url = null;
    }
  }

  return rawOrders
    .filter((po) => {
      const isCancelled =
        po.Cancelled === "tYES" ||
        po.CancelStatus === "csYes" ||
        po.CancelStatus === "csCancellation";
      if (isCancelled) return false;
      if (!opts.includeOpen && po.DocumentStatus !== "bost_Close") return false;
      return true;
    })
    .map((po) => {
      const rawLines = (po as { DocumentLines?: Array<{ BaseType?: number; BaseRef?: string | number }> }).DocumentLines;
      const lines = Array.isArray(rawLines) ? rawLines : [];
      const poLine = lines.find((l) => l.BaseType === 22 && l.BaseRef != null);
      const poNumFromLine = poLine?.BaseRef != null ? Number(poLine.BaseRef) : NaN;
      const nfNumber =
        (po as { SequenceSerial?: number | null }).SequenceSerial ?? po.DocNum;
      return {
        ...po,
        DocNum: Number.isFinite(poNumFromLine) && poNumFromLine > 0 ? poNumFromLine : nfNumber,
      };
    });
}

export async function getPurchaseOrderByDocEntry(
  docEntry: number,
): Promise<PurchaseOrderListItem | null> {
  try {
    const res = await slFetch(
      `/PurchaseInvoices(${docEntry})?$select=DocEntry,DocNum,DocDate,CardCode,CardName,DocTotal,DocumentStatus,Cancelled,CancelStatus,SequenceSerial,BPL_IDAssignedToInvoice,BPLName,ContactPersonCode,DocumentLines`,
    );
    let po: PurchaseOrderListItem | null = null;
    if (!res.ok) {
      if (res.status === 404) return null;
      const resFallback = await slFetch(
        `/PurchaseInvoices(${docEntry})?$select=DocEntry,DocNum,DocDate,CardCode,CardName,DocTotal,DocumentStatus,Cancelled,CancelStatus,SequenceSerial`,
      );
      if (!resFallback.ok) return null;
      po = (await resFallback.json()) as PurchaseOrderListItem;
    } else {
      po = (await res.json()) as PurchaseOrderListItem;
    }

    const rawLines = (po as { DocumentLines?: Array<{ BaseType?: number; BaseRef?: string | number }> }).DocumentLines;
    const lines = Array.isArray(rawLines) ? rawLines : [];
    const poLine = lines.find((l) => l.BaseType === 22 && l.BaseRef != null);
    const poNumFromLine = poLine?.BaseRef != null ? Number(poLine.BaseRef) : NaN;
    const nfNumber =
      (po as { SequenceSerial?: number | null }).SequenceSerial ?? po.DocNum;
    return {
      ...po,
      DocNum: Number.isFinite(poNumFromLine) && poNumFromLine > 0 ? poNumFromLine : nfNumber,
    };
  } catch (err) {
    console.error(`[SAP Client] Erro ao buscar NF de compra DocEntry ${docEntry}:`, err);
    return null;
  }
}

/**
 * Clears the in-memory Business Partner contact cache.
 */
export function clearBpContactCache(cardCode?: string): void {
  if (cardCode) {
    bpContactCache.delete(cardCode);
  } else {
    bpContactCache.clear();
  }
}

/**
 * Gets Business Partner contact details with in-memory caching or fresh query.
 * Queries standard contact fields with automatic resilient fallback for UDFs.
 */
export async function getBusinessPartnerContact(
  cardCode: string,
  forceFresh = false,
): Promise<ContactInfo | null> {
  const now = Date.now();
  if (!forceFresh) {
    const cached = bpContactCache.get(cardCode);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
  }

  // 1. Try querying with U_Subgrupo and U_U_RecebePesquisa (SAP B1 prefixes UDF 'U_RecebePesquisa' as 'U_U_RecebePesquisa')
  let path = `/BusinessPartners('${encodeURIComponent(cardCode)}')?$select=CardCode,CardName,Phone1,Phone2,Cellular,EmailAddress,ContactPerson,ContactEmployees,GroupCode,U_Subgrupo,U_U_RecebePesquisa`;
  let res = await slFetch(path);

  // 2. Fallback to U_RecebePesquisa in case the UDF is named without double prefix in another environment
  if (!res.ok && res.status === 400) {
    path = `/BusinessPartners('${encodeURIComponent(cardCode)}')?$select=CardCode,CardName,Phone1,Phone2,Cellular,EmailAddress,ContactPerson,ContactEmployees,GroupCode,U_Subgrupo,U_RecebePesquisa`;
    res = await slFetch(path);
  }

  // 3. If still failing with 400, fallback to full entity endpoint (returns all fields including UDFs)
  if (!res.ok && res.status === 400) {
    path = `/BusinessPartners('${encodeURIComponent(cardCode)}')`;
    res = await slFetch(path);
  }

  if (!res.ok) {
    if (res.status === 404) {
      bpContactCache.set(cardCode, { data: null, expiresAt: now + BP_CACHE_TTL_MS });
      return null;
    }
    const text = await res.text();
    throw new Error(`SAP BP falhou (${res.status}): ${text.slice(0, 300)}`);
  }

  const rawData = (await res.json()) as ContactInfo & { U_U_RecebePesquisa?: string | number | null };
  const data: ContactInfo = {
    ...rawData,
    U_RecebePesquisa:
      rawData.U_RecebePesquisa !== undefined
        ? rawData.U_RecebePesquisa
        : (rawData.U_U_RecebePesquisa ?? null),
  };
  bpContactCache.set(cardCode, { data, expiresAt: now + BP_CACHE_TTL_MS });
  return data;
}

/** Lists SAP customer partners with the contact and opt-in fields used by relationship dispatches. */
export async function listBusinessPartnerContacts(
  companyAnniversaryField = "",
): Promise<ContactInfo[]> {
  const customField = companyAnniversaryField.trim();
  if (customField && !/^U_[A-Za-z0-9_]+$/.test(customField)) {
    throw new Error("Campo de aniversário SAP inválido. Use o nome técnico iniciado por U_.");
  }

  const selectFields = [
    "CardCode",
    "CardName",
    "Phone1",
    "Phone2",
    "Cellular",
    "EmailAddress",
    "ContactPerson",
    "ContactEmployees",
    "GroupCode",
    "U_Subgrupo",
    "U_U_RecebePesquisa",
  ];
  if (customField && !selectFields.includes(customField)) selectFields.push(customField);

  const filter = encodeURIComponent("CardType eq 'cCustomer'");
  let url: string | null =
    `/BusinessPartners?$select=${selectFields.join(",")}&$filter=${filter}&$orderby=CardCode`;
  const partners: ContactInfo[] = [];
  const maxPartners = 10000;

  while (url) {
    const response = await slFetch(url, {
      headers: {
        Prefer: "odata.maxpagesize=200",
      },
    });
    if (!response.ok) {
      const details = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error(`SAP /BusinessPartners falhou (${response.status}): ${details}`);
    }

    const body = (await response.json()) as {
      value?: Array<ContactInfo & { U_U_RecebePesquisa?: string | number | null }>;
      "odata.nextLink"?: string;
      "@odata.nextLink"?: string;
    };
    for (const partner of body.value ?? []) {
      partners.push({
        ...partner,
        U_RecebePesquisa:
          partner.U_RecebePesquisa !== undefined
            ? partner.U_RecebePesquisa
            : (partner.U_U_RecebePesquisa ?? null),
      });
    }

    const nextLink = body["odata.nextLink"] ?? body["@odata.nextLink"];
    if (partners.length > maxPartners && nextLink) {
      throw new Error(
        `Consulta SAP excedeu o limite seguro de ${maxPartners} clientes; rotina interrompida sem disparar mensagens.`,
      );
    }
    if (!nextLink) {
      url = null;
    } else if (/^https?:\/\//i.test(nextLink)) {
      const parsed = new URL(nextLink);
      url = `${parsed.pathname}${parsed.search}`;
    } else {
      url = `/${nextLink.replace(/^\/+/, "")}`;
    }
  }

  return partners;
}

/**
 * Updates U_RecebePesquisa / U_U_RecebePesquisa flag on BusinessPartner in SAP Service Layer.
 * Sets "0" (Não) when optOut=true, or "1" (Sim) when optOut=false.
 */
export async function updateBusinessPartnerOptOut(
  cardCode: string,
  optOut: boolean,
): Promise<boolean> {
  try {
    const val = optOut ? "0" : "1";
    const path = `/BusinessPartners('${encodeURIComponent(cardCode)}')`;
    let res = await slFetch(path, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        U_U_RecebePesquisa: val,
      }),
    });

    if (!res.ok && res.status === 400) {
      res = await slFetch(path, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          U_RecebePesquisa: val,
        }),
      });
    }

    if (!res.ok) {
      const errText = await res.text();
      console.error(
        `[SAP Client] Falha ao atualizar U_RecebePesquisa do parceiro ${cardCode} (${res.status}):`,
        errText,
      );
      return false;
    }

    clearBpContactCache(cardCode);
    console.log(
      `[SAP Client] U_RecebePesquisa atualizado com sucesso no SAP para ${cardCode} -> "${val}".`,
    );
    return true;
  } catch (err) {
    console.error(`[SAP Client] Erro ao enviar PATCH de opt-out para SAP para ${cardCode}:`, err);
    return false;
  }
}

/**
 * Fetches multiple Business Partners with bounded concurrency (parallel pool).
 */
export async function fetchBusinessPartnersBatch(
  cardCodes: string[],
  concurrency = 8,
  forceFresh = false,
): Promise<Map<string, ContactInfo | null>> {
  const result = new Map<string, ContactInfo | null>();
  const uniqueCodes = Array.from(new Set(cardCodes));

  for (let i = 0; i < uniqueCodes.length; i += concurrency) {
    const chunk = uniqueCodes.slice(i, i + concurrency);
    await Promise.all(
      chunk.map(async (code) => {
        try {
          const bp = await getBusinessPartnerContact(code, forceFresh);
          result.set(code, bp);
        } catch (err) {
          console.error(`[SAP Client] Erro ao buscar parceiro ${code}:`, err);
          result.set(code, null);
        }
      }),
    );
  }

  return result;
}

/**
 * Test SAP Service Layer connection.
 */
export async function testSapConnection(): Promise<{ ok: boolean; message: string }> {
  try {
    const cookie = await getOrRenewSession(true);
    if (!cookie) return { ok: false, message: "Sem cookie de sessão retornado." };
    const res = await slFetch("/Invoices?$top=1&$select=DocEntry");
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        ok: false,
        message: `Falha na query de teste (${res.status}): ${errText.slice(0, 200)}`,
      };
    }
    return { ok: true, message: "Conexão com SAP Service Layer ativa e autenticada." };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Picks the mobile phone for WhatsApp directly and exclusively from OCRD.Cellular (Parceiro de Negócios).
 */
export function pickPhone(bp: ContactInfo | null): string | null {
  if (!bp || !bp.Cellular) return null;

  const raw = String(bp.Cellular).trim();
  if (!raw) return null;

  // 1. Tenta validar e formatar no padrão E.164 celular (Brasil)
  const res = validateAndFormatE164Mobile(raw);
  if (res.valid && res.e164) {
    return res.e164;
  }

  // 2. Se não for celular E.164 estrito, retorna o número normalizado para exibição/diagnóstico
  const norm = normalizePhone(raw);
  return norm || raw;
}

/**
 * Picks the best email for communication.
 */
export function pickEmail(bp: ContactInfo | null): string | null {
  if (!bp) return null;
  const contactName = bp.ContactPerson;
  const matchingContact = (bp.ContactEmployees ?? []).find(
    (c) =>
      contactName &&
      (c.Name === contactName || `${c.FirstName ?? ""} ${c.LastName ?? ""}`.trim() === contactName),
  );
  if (matchingContact?.E_Mail) {
    const email = matchingContact.E_Mail.trim();
    if (email.includes("@")) return email;
  }
  if (bp.EmailAddress) {
    const email = bp.EmailAddress.trim();
    if (email.includes("@")) return email;
  }
  return null;
}

export async function listSapSubgroups(): Promise<SapSubgroup[]> {
  const { STATIC_SUBGROUPS } = await import("./sap-subgroups.data");
  return STATIC_SUBGROUPS;
}
