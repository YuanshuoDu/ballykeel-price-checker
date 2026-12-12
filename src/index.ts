import { authenticate, countLoginAttempt, endSession, equalToken, readSession, startSession } from "./auth.js";
import type { Session } from "./auth.js";
import type { Database } from "./database.js";
import {
  applyCatalogue,
  cancelCataloguePreview,
  CatalogueError,
  prepareCataloguePreview,
  getCatalogueStatus,
  MAX_CATALOGUE_BYTES,
  parseCatalogue,
  undoCatalogue,
} from "./catalogue.js";
import { findParts, readFilters } from "./search.js";
import { isTier, type Tier } from "./pricing.js";
import { errorView, loginView, previewView, staffView, tradeView } from "./views.js";

interface Env {
  DB: Database;
}

interface Customer {
  id: string;
  name: string;
  email: string;
  tier: Tier;
}

class RequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const pageHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

const notices: Record<string, string> = {
  imported: "Catalogue updated. Trade accounts now see the new parts and prices.",
  restored: "Catalogue restored to its state before the last import.",
  tier: "Price level saved. The new pricing applies to the garage immediately.",
};

function page(html: string, status = 200): Response {
  return new Response(html, { status, headers: pageHeaders });
}

export function signInPage(method: string): Response {
  return new Response(method === "HEAD" ? null : loginView({ demo: true }), { headers: pageHeaders });
}

function redirect(location: string, cookie?: string): Response {
  const headers = new Headers(pageHeaders);
  headers.set("Location", location);
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function landing(session: Session): string {
  return session.user.role === "staff" ? "/staff" : "/trade";
}

function requireOrigin(request: Request, url: URL) {
  if (request.headers.get("Origin") !== url.origin) {
    throw new RequestError(403, "This action must be submitted from the Ballykeel portal.");
  }
}

async function readForm(request: Request, maxBytes: number): Promise<FormData> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)(?:\s*;|$)/i.test(contentType)) {
    throw new RequestError(400, "Submit the form again using the appropriate fields.");
  }

  if (!request.body) throw new RequestError(400, "The form was empty.");
  if (Number(request.headers.get("Content-Length")) > maxBytes) {
    throw new RequestError(413, "The form or file is too large.");
  }

  const bytes = new Uint8Array(maxBytes);
  const reader = request.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.length > maxBytes) {
        await reader.cancel();
        throw new RequestError(413, "The form or file is too large.");
      }
      bytes.set(chunk.value, length);
      length += chunk.value.length;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return await new Response(bytes.subarray(0, length), { headers: { "Content-Type": contentType } }).formData();
  } catch {
    throw new RequestError(400, "The form could not be read. Try submitting it again.");
  }
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

async function login(db: Database, request: Request): Promise<Response> {
  const form = await readForm(request, 4096);
  const email = field(form, "email").trim().toLowerCase();
  const password = field(form, "password");
  const invalidMessage = "The email or password was incorrect. Please try again.";
  if (!email || email.length > 254 || !password || password.length > 128) {
    return page(loginView({ demo: true, email: email.slice(0, 254), error: invalidMessage }), 401);
  }
  const attempt = await countLoginAttempt(db, request);
  if (!attempt.allowed) {
    const response = page(loginView({ demo: true, email, error: "Too many sign-in attempts. Try again in a few minutes." }), 429);
    response.headers.set("Retry-After", String(attempt.retryAfter));
    return response;
  }

  const user = await authenticate(db, email, password);
  if (!user) return page(loginView({ demo: true, email, error: invalidMessage }), 401);
  const cookie = await startSession(db, request, user.id, attempt);
  return redirect(user.role === "staff" ? "/staff" : "/trade", cookie);
}

async function staffDashboard(
  db: Database,
  session: Session,
  options: { notice?: string; error?: string; status?: number } = {},
): Promise<Response> {
  const [customers, status] = await Promise.all([
    db.prepare("SELECT id, name, email, tier FROM users WHERE role = 'trade' ORDER BY name").all<Customer>(),
    getCatalogueStatus(db),
  ]);
  return page(staffView({
    name: session.user.name,
    csrf: session.csrf,
    customers: customers.results,
    partCount: status.partCount,
    catalogueRevision: status.revision,
    canUndo: status.undoAvailable,
    notice: options.notice,
    error: options.error,
  }), options.status);
}

async function preview(db: Database, session: Session, form: FormData): Promise<Response> {
  const file = form.get("catalogue");
  if (!(file instanceof File) || file.size === 0 || !file.name.toLowerCase().endsWith(".csv")) {
    throw new CatalogueError("Choose a non-empty .csv file.");
  }
  if (file.size > MAX_CATALOGUE_BYTES) {
    throw new CatalogueError("Choose a CSV file no larger than 128 KB.");
  }

  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await file.arrayBuffer());
  } catch {
    throw new CatalogueError("Save the spreadsheet as a UTF-8 CSV and try again.");
  }

  const parsed = parseCatalogue(source);
  const { previewId, changes } = await prepareCataloguePreview(db, session.user.id, parsed.parts);
  return page(previewView({
    name: session.user.name,
    csrf: session.csrf,
    previewId,
    changes,
    preview: parsed,
    filename: file.name.slice(0, 140),
  }), parsed.parts.length ? 200 : 422);
}

async function staffAction(
  db: Database,
  session: Session,
  pathname: string,
  form: FormData,
  customerId?: string,
): Promise<Response> {
  try {
    if (pathname === "/staff/preview") return await preview(db, session, form);
    if (pathname === "/staff/cancel") {
      await cancelCataloguePreview(db, field(form, "previewId"), session.user.id);
      return redirect("/staff");
    }
    if (pathname === "/staff/import") {
      await applyCatalogue(db, field(form, "previewId"), session.user.id);
      return redirect("/staff?notice=imported");
    }
    if (pathname === "/staff/undo") {
      const revision = field(form, "revision");
      if (!/^\d{1,15}$/.test(revision)) throw new RequestError(400, "Open the staff page and try again.");
      await undoCatalogue(db, Number(revision));
      return redirect("/staff?notice=restored");
    }

    if (!customerId) throw new RequestError(404, "The trade account could not be found.");
    const tier = field(form, "tier");
    const previousTier = field(form, "previousTier");
    if (!isTier(tier) || !isTier(previousTier)) {
      throw new RequestError(400, "Open the staff dashboard and select a valid price level.");
    }
    const result = await db.prepare(
      "UPDATE users SET tier = ? WHERE id = ? AND role = 'trade' AND tier = ?",
    ).bind(tier, customerId, previousTier).run();
    if (!result.meta.changes) {
      return staffDashboard(db, session, {
        status: 409,
        error: "The account changed since you opened this page. Check its current price level and try again.",
      });
    }
    return redirect("/staff?notice=tier");
  } catch (error) {
    if (!(error instanceof CatalogueError)) throw error;
    return staffDashboard(db, session, {
      error: error.message,
      status: pathname === "/staff/preview" ? 422 : 409,
    });
  }
}

async function route(request: Request, db: Database, url: URL): Promise<Response> {
  const { pathname, searchParams } = url;
  const method = request.method === "HEAD" ? "GET" : request.method;

  if (method === "POST" && pathname === "/login") {
    requireOrigin(request, url);
    return login(db, request);
  }

  const customerId = /^\/staff\/customers\/([a-z0-9-]{1,60})\/tier$/.exec(pathname)?.[1];
  const staffPost = method === "POST" && (
    ["/staff/preview", "/staff/import", "/staff/cancel", "/staff/undo"].includes(pathname) || !!customerId
  );
  const logout = method === "POST" && pathname === "/logout";
  const staffPage = pathname === "/staff" || pathname === "/staff/sample.csv";
  if (!(method === "GET" && (pathname === "/" || pathname === "/trade" || staffPage)) && !staffPost && !logout) {
    throw new RequestError(404, "This page could not be found.");
  }

  const session = await readSession(db, request);
  if (pathname === "/") return session ? redirect(landing(session)) : signInPage(request.method);
  if (!session) return redirect("/");
  if ((staffPage || staffPost) && session.user.role !== "staff") {
    throw new RequestError(403, "This page is available to Ballykeel staff.");
  }
  if (pathname === "/trade" && session.user.role !== "trade") {
    throw new RequestError(403, "This page is available to trade accounts.");
  }

  if (method === "POST") {
    requireOrigin(request, url);
    const form = await readForm(request, pathname === "/staff/preview" ? MAX_CATALOGUE_BYTES + 8192 : 4096);
    if (!equalToken(field(form, "csrf"), session.csrf)) {
      throw new RequestError(403, "Open the portal again before repeating this action.");
    }
    if (logout) return redirect("/", await endSession(db, request, session));
    return staffAction(db, session, pathname, form, customerId);
  }
  if (pathname === "/staff") {
    const code = searchParams.get("notice") ?? "";
    return staffDashboard(db, session, { notice: Object.hasOwn(notices, code) ? notices[code] : undefined });
  }
  if (pathname === "/staff/sample.csv") {
    // Keep the sample private and available without filesystem access on Workers.
    const sample = [
      "part_number,description,list_price,stock",
      "BRK-1042,Front brake pads Ford Focus 2015-2018,58.00,15",
      'LMP-5540,"Headlamp bulb H7, 12V 55W",5.95,25',
      "EXH-7710,Exhaust clamp 50mm,,15",
      "",
    ].join("\r\n");
    return new Response(sample, { headers: {
      ...pageHeaders,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="friday-update.csv"',
    } });
  }

  if (session.user.role !== "trade") throw new RequestError(403, "A trade account is required.");
  const filters = readFilters(searchParams);
  const suggest = searchParams.get("suggest") === "1";
  const results = await findParts(db, filters, session.user.tier, suggest);
  if (suggest) {
    const choices = results.parts.map(({ partNumber, description }) => ({ partNumber, description }));
    return Response.json(choices, { headers: { ...pageHeaders, "Content-Type": "application/json; charset=utf-8" } });
  }
  const response = page(tradeView({
    name: session.user.name, tier: session.user.tier, csrf: session.csrf, filters, results,
  }), results.error ? 400 : 200);
  // Only the trade page needs script and same-origin fetch access for autocomplete.
  response.headers.set("Content-Security-Policy",
    pageHeaders["Content-Security-Policy"] + "; script-src 'self'; connect-src 'self'");
  return response;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const response = await route(request, env.DB, new URL(request.url));
      return request.method === "HEAD" ? new Response(null, response) : response;
    } catch (error) {
      if (error instanceof RequestError) {
        return page(errorView({
          status: error.status,
          title: error.status === 403 ? "Access restricted" : "That request could not be completed",
          message: error.message,
          backHref: "/",
        }), error.status);
      }
      console.error("Portal request failed", error instanceof Error ? error.name : "UnknownError");
      return page(errorView({
        status: 500,
        title: "Something went wrong",
        message: "The portal could not complete that request. Please try again in a moment.",
        backHref: "/",
      }), 500);
    }
  },
} satisfies ExportedHandler<{ DB: D1Database }>;
