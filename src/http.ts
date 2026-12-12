export class RequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export const pageHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

export function page(html: string, status = 200): Response {
  return new Response(html, { status, headers: pageHeaders });
}

export function redirect(location: string, cookie?: string): Response {
  const headers = new Headers(pageHeaders);
  headers.set("Location", location);
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export function requireOrigin(request: Request, url: URL) {
  if (request.headers.get("Origin") !== url.origin) {
    throw new RequestError(403, "This action must be submitted from the Ballykeel portal.");
  }
}

export async function readForm(request: Request, maxBytes: number): Promise<FormData> {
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

export function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
