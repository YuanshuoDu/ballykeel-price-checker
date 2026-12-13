import { accountDirectory, profile, recover, registration } from "./account-routes.js";
import { addressRoute } from "./address-routes.js";
import { couponAdmin } from "./coupon-admin.js";
import { discountAdmin } from "./discount-admin.js";
import { imageRoute } from "./part-images.js";
import { inventoryRoute } from "./inventory-routes.js";
import { LOW_STOCK_MAX } from "./inventory.js";
import { cartCount, cartQuantities } from "./commerce.js";
import { cartRoute, ordersRoute } from "./commerce-routes.js";
import { field, page, pageHeaders, readForm, redirect, RequestError, requireOrigin } from "./http.js";
import { authenticate, countLoginAttempt, endSession, equalToken, readSession, startSession } from "./auth.js";
import type { Session } from "./auth.js";
import type { Database } from "./database.js";
import {
  applyCatalogue,
  cancelCataloguePreview,
  CatalogueError,
  CSV_HEADERS,
  prepareCataloguePreview,
  getCatalogueStatus,
  MAX_CATALOGUE_BYTES,
  undoCatalogue,
} from "./catalogue.js";
import { findParts, readFilters } from "./search.js";
import { isTier, type Tier } from "./pricing.js";
import { errorView, loginView, staffView, tradeView } from "./views.js";
import { previewView, uploadsView, detailView } from "./upload-views.js";
import { listUploads, prepareCorrection, uploadDetail } from "./upload-history.js";
import { columnOptions, convertTable, readDelimited } from "./tabular.js";
import { readWorkbook } from "./workbook.js";

interface Env {
  DB: Database;
}

interface Customer {
  id: string;
  name: string;
  email: string;
  tier: Tier;
}

const notices: Record<string, string> = {
  imported: "Catalogue updated. Trade accounts now see the new parts and prices.",
  restored: "Catalogue restored to its state before the last import.",
  tier: "Price level saved. The new pricing applies to the garage immediately.",
};

export function signInPage(method: string, notice?: string | null): Response {
  const message = notice === "requested" ? "New requests are awaiting staff approval. Sign in once your garage has been approved."
    : notice === "password" ? "Password changed. Sign in again on each device." : undefined;
  return new Response(method === "HEAD" ? null : loginView({ demo: true, notice: message }), { headers: pageHeaders });
}

function landing(session: Session): string {
  return session.user.role === "staff" ? "/staff" : "/trade";
}

async function login(db: Database, request: Request): Promise<Response> {
  const form = await readForm(request, 4096);
  const email = field(form, "email").trim().toLowerCase();
  const password = field(form, "password");
  const invalidMessage = "Check your email and password. Your account must also be active and approved.";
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
  const cookie = user && await startSession(db, request, user, attempt);
  if (!user || !cookie) return page(loginView({ demo: true, email, error: invalidMessage }), 401);
  return redirect(user.role === "staff" ? "/staff" : "/trade", cookie);
}

async function staffDashboard(
  db: Database,
  session: Session,
  options: { notice?: string; error?: string; status?: number } = {},
): Promise<Response> {
  const [customers, status, latest, queue] = await Promise.all([
    db.prepare("SELECT id, name, email, tier FROM users WHERE role = 'trade' AND status = 'active' ORDER BY name").all<Customer>(),
    getCatalogueStatus(db),
    listUploads(db, 1),
    db.prepare(`
      SELECT (SELECT count(*) FROM users WHERE status = 'pending') AS pending,
        (SELECT count(*) FROM orders WHERE status = 'Submitted') AS submitted,
        (SELECT count(*) FROM parts WHERE stock BETWEEN 1 AND ${LOW_STOCK_MAX}) AS low,
        (SELECT count(*) FROM parts WHERE stock = 0) AS empty
    `).first<{ pending: number; submitted: number; low: number; empty: number }>(),
  ]);
  const response = page(staffView({
    name: session.user.name,
    csrf: session.csrf,
    customers: customers.results,
    pending: queue?.pending,
    submitted: queue?.submitted,
    low: queue?.low,
    empty: queue?.empty,
    partCount: status.partCount,
    catalogueRevision: status.revision,
    canUndo: status.undoAvailable,
    latest: latest[0],
    notice: options.notice,
    error: options.error,
  }), options.status);
  response.headers.set("Content-Security-Policy", pageHeaders["Content-Security-Policy"] + "; connect-src 'self'");
  return response;
}

async function readUpload(form: FormData) {
  const file = form.get("catalogue");
  if (form.getAll("catalogue").length !== 1 || !(file instanceof File) || !file.size || !/\.(csv|tsv|xlsx)$/i.test(file.name)) {
    throw new CatalogueError("Choose one non-empty CSV, TSV or XLSX file.");
  }
  if (file.size > MAX_CATALOGUE_BYTES) throw new CatalogueError("Choose a file no larger than 128 KB.");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const workbook = /\.xlsx$/i.test(file.name) ? readWorkbook(bytes) : null;
  const table = workbook ? { rows: workbook.rows, format: "Excel · " + workbook.sheet } : readDelimited(bytes);
  const filename = file.name.split(/[\\/]/).at(-1)!.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, 140);
  return { ...table, filename, sparse: Boolean(workbook) };
}

async function preview(db: Database, session: Session, form: FormData): Promise<Response> {
  const { rows, format, filename, sparse } = await readUpload(form);
  const positions = CSV_HEADERS.map(key => field(form, "column_" + key));
  const manual = positions.some(Boolean) ? positions.map(value => /^\d{1,2}$/.test(value) ? Number(value) : -1) : undefined;
  const converted = convertTable(rows, format, sparse, manual);
  const checkMapping = Boolean(manual || converted.normalized || converted.ignored.length ||
    converted.columns.some(({ header, field }) => header.toLowerCase() !== field));
  const staged = await prepareCataloguePreview(db, session.user.id, converted.preview.parts, {
    filename, csv: converted.preview, checkMapping,
  });
  return page(previewView({
    name: session.user.name, csrf: session.csrf, ...staged, file: converted, checkMapping, filename,
  }), converted.preview.parts.length ? 200 : 422);
}

function revisionNumber(value: string) {
  if (!/^\d{1,15}$/.test(value)) throw new RequestError(400, "Open the staff page and try again.");
  return Number(value);
}

async function staffAction(
  db: Database,
  session: Session,
  pathname: string,
  form: FormData,
  customerId?: string,
): Promise<Response> {
  try {
    if (pathname === "/staff/columns") {
      const { rows } = await readUpload(form);
      return Response.json(columnOptions(rows), { headers: { "Cache-Control": "private, no-store" } });
    }
    if (pathname === "/staff/preview") return await preview(db, session, form);
    if (pathname === "/staff/cancel") {
      await cancelCataloguePreview(db, field(form, "previewId"), session.user.id);
      return redirect("/staff");
    }
    if (pathname === "/staff/import") {
      await applyCatalogue(db, field(form, "previewId"), session.user.id, field(form, "acknowledge") === "yes");
      return redirect("/staff?notice=imported");
    }
    if (pathname === "/staff/corrections") {
      const from = revisionNumber(field(form, "revision"));
      const correction = await prepareCorrection(db, session.user.id, from, revisionNumber(field(form, "expected")));
      return page(previewView({ name: session.user.name, csrf: session.csrf, from, ...correction }));
    }
    if (pathname === "/staff/undo") {
      await undoCatalogue(db, revisionNumber(field(form, "revision")), session.user.id);
      return redirect("/staff?notice=restored");
    }

    if (!customerId) throw new RequestError(404, "The trade account could not be found.");
    const tier = field(form, "tier");
    const previousTier = field(form, "previousTier");
    if (!isTier(tier) || !isTier(previousTier)) {
      throw new RequestError(400, "Open the staff dashboard and select a valid price level.");
    }
    const result = await db.prepare(
      "UPDATE users SET tier = ? WHERE id = ? AND role = 'trade' AND status = 'active' AND tier = ?",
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
    if (pathname === "/staff/columns") {
      return Response.json({ error: error.message }, { status: 422, headers: { "Cache-Control": "private, no-store" } });
    }
    return staffDashboard(db, session, {
      error: error.message,
      status: pathname === "/staff/preview" ? 422 : 409,
    });
  }
}

async function route(request: Request, db: Database, url: URL): Promise<Response> {
  const { pathname, searchParams } = url;
  const method = request.method === "HEAD" ? "GET" : request.method;

  const post = method === "POST";
  if (method !== "GET" && !post) throw new RequestError(405, "This method is unavailable.");
  if (post) requireOrigin(request, url);
  if (post && pathname === "/login") return login(db, request);

  const session = await readSession(db, request);
  if (pathname === "/register" || pathname === "/recover") {
    if (session) return redirect(landing(session));
    const handler = pathname === "/register" ? registration : recover;
    return handler(db, request, post ? await readForm(request, 8192) : undefined);
  }
  if (!post && pathname === "/") return session ? redirect(landing(session)) : signInPage(request.method, searchParams.get("notice"));

  const staffPath = pathname === "/staff" || pathname.startsWith("/staff/");
  const tierId = /^\/staff\/customers\/([a-z0-9-]{1,60})\/tier$/.exec(pathname)?.[1];
  const accountId = /^\/staff\/accounts\/([a-z0-9-]{1,60})$/.exec(pathname)?.[1];
  const orderId = /^\/(?:staff\/)?orders\/([a-f0-9-]{36})(?:\/status)?$/.exec(pathname)?.[1];
  const orders = post ? orderId && pathname.endsWith("/status")
    : pathname === "/orders" || pathname === "/staff/orders" || (orderId && !pathname.endsWith("/status"));
  const addresses = pathname === "/account/addresses" || pathname.startsWith("/account/addresses/");
  const coupons = pathname === "/staff/coupons";
  const discounts = pathname === "/staff/discounts";
  const photoRead = !post && /^\/part-images\/[a-f0-9-]{36}$/.test(pathname);
  const photoWrite = post && pathname === "/staff/images";
  const inventory = ["/staff/inventory", "/staff/inventory/new", "/staff/inventory/delete"].includes(pathname);
  const cart = post ? ["/cart/add", "/cart/update", "/cart/remove", "/cart/review", "/cart/checkout",
    "/cart/coupon", "/cart/coupon/remove"].includes(pathname)
    : pathname === "/cart" || pathname === "/cart/review";
  const account = post ? ["/account/password", "/account/sessions", "/account/recovery"].includes(pathname) : pathname === "/account";
  const directory = post ? !!accountId : pathname === "/staff/accounts";
  const uploads = !post && /^\/staff\/uploads(?:\/(\d{1,15}))?$/.exec(pathname);
  const uploadFile = pathname === "/staff/preview" || pathname === "/staff/columns";
  const catalogue = post ? !!tierId || uploadFile || ["/staff/import", "/staff/cancel", "/staff/undo", "/staff/corrections"].includes(pathname)
    : !!uploads || pathname === "/staff" || pathname === "/staff/sample.csv" || pathname === "/trade";
  const logout = post && pathname === "/logout";
  if (!cart && !account && !addresses && !coupons && !discounts && !photoRead && !photoWrite &&
      !inventory && !directory && !orders && !catalogue && !logout) {
    throw new RequestError(404, "This page could not be found.");
  }
  if (!session) return redirect("/");
  if (photoRead) return imageRoute(db, session, url);
  const staff = session.user.role === "staff";
  if (!logout && !account && staff !== staffPath) {
    throw new RequestError(403, staffPath ? "This page is available to Ballykeel staff." : "This page is available to trade accounts.");
  }

  let form: FormData | undefined;
  if (post) {
    const limit = photoWrite ? 256 * 1024 : uploadFile ? MAX_CATALOGUE_BYTES + 8192 : 8192;
    form = await readForm(request, limit);
    if (!equalToken(field(form, "csrf"), session.csrf)) {
      throw new RequestError(403, "Open the portal again before repeating this action.");
    }
    if (logout) return redirect("/", await endSession(db, request, session));
  }

  if (addresses) return addressRoute(db, session, url, form);
  if (photoWrite) return imageRoute(db, session, url, form);
  if (discounts) return discountAdmin(db, session, url, form);
  if (coupons) return couponAdmin(db, session, url, form);
  if (inventory) return inventoryRoute(db, session, url, form);
  if (directory) return accountDirectory(db, session, url, accountId, form);
  if (account) {
    return profile(db, request, session, {
      name: session.user.name, csrf: session.csrf, current: "/account",
      cartCount: staff ? undefined : await cartCount(db, session.user.id),
    }, url, form);
  }
  if (cart) return cartRoute(db, session, url, form, request.headers.get("Accept") === "application/json");
  if (orders) return ordersRoute(db, session, url, orderId, form);
  if (uploads) {
    const signedIn = { name: session.user.name, csrf: session.csrf, current: "/staff/uploads" };
    if (!uploads[1]) return page(uploadsView(signedIn, await listUploads(db)));
    const detail = await uploadDetail(db, Number(uploads[1]));
    if (!detail) throw new RequestError(404, "This upload is no longer in the recent history.");
    return page(detailView(signedIn, detail));
  }
  if (form) return staffAction(db, session, pathname, form, tierId);
  if (pathname === "/staff") {
    const code = searchParams.get("notice") ?? "";
    return staffDashboard(db, session, { notice: Object.hasOwn(notices, code) ? notices[code] : undefined });
  }
  if (pathname === "/staff/sample.csv") {
    // Keep the sample private and available without filesystem access on Workers.
    const blank = searchParams.get("blank") === "1";
    const sample = [
      CSV_HEADERS.join(","),
      "BRK-1042,Front brake pads Ford Focus 2015-2018,58.00,15",
      'LMP-5540,"Headlamp bulb H7, 12V 55W",5.95,25',
      "EXH-7710,Exhaust clamp 50mm,,15",
      "",
    ].join("\r\n");
    return new Response(blank ? CSV_HEADERS.join(",") + "\r\n" : sample, { headers: {
      ...pageHeaders,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": blank ? 'attachment; filename="catalogue-template.csv"' : 'attachment; filename="friday-update.csv"',
    } });
  }

  if (session.user.role !== "trade") throw new RequestError(403, "A trade account is required.");
  const filters = readFilters(searchParams);
  const preferredGrid = (request.headers.get("Cookie") ?? "").split(";")
    .some(cookie => cookie.trim() === "ballykeel_view=grid");
  if (!searchParams.has("view") && preferredGrid) filters.view = "grid";
  const suggest = searchParams.get("suggest") === "1";
  const results = await findParts(db, filters, session.user.tier, suggest);
  if (suggest) {
    const choices = results.parts.map(({ partNumber, description }) => ({ partNumber, description }));
    return Response.json(choices, { headers: { ...pageHeaders, "Content-Type": "application/json; charset=utf-8" } });
  }
  const cartData = await cartQuantities(db, session.user.id);
  const response = page(tradeView({
    name: session.user.name, tier: session.user.tier, csrf: session.csrf, filters, results,
    cartCount: cartData.itemCount,
    quantities: cartData.quantities,
    added: searchParams.get("added") ?? "",
  }), results.error ? 400 : 200);
  response.headers.set("Content-Security-Policy", pageHeaders["Content-Security-Policy"] + "; connect-src 'self'");
  // Only an explicit layout switch updates the browser's session preference.
  const view = searchParams.get("view");
  if ((view === "grid" || view === "list") && (view === "grid") !== preferredGrid) {
    const cookie = view === "grid" ? "ballykeel_view=grid" : "ballykeel_view=; Max-Age=0";
    response.headers.append("Set-Cookie", cookie + "; Path=/trade; HttpOnly; SameSite=Lax" +
      (url.protocol === "https:" ? "; Secure" : ""));
  }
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
