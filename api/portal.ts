import { BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { serveSnapshot, type SnapshotStore } from "../src/hosting/snapshot.js";

const pathname = process.env.VERCEL_ENV === "production" ? "live/portal.sqlite" : "preview/portal.sqlite";

const store: SnapshotStore = {
  async read() {
    const result = await get(pathname, { access: "private", useCache: false });
    if (!result) return null;
    if (result.statusCode !== 200) throw new Error("Cannot read the catalogue snapshot.");
    const data = new Uint8Array(await new Response(result.stream).arrayBuffer());
    return { data, etag: result.blob.etag };
  },

  async save(data, previousEtag) {
    try {
      await put(pathname, Buffer.from(data), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: previousEtag !== undefined,
        ifMatch: previousEtag,
        contentType: "application/octet-stream",
      });
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return false;
      throw error;
    }
  },
};

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      // Never use a caller-supplied Cloudflare header on the Vercel deployment.
      const headers = new Headers(request.headers);
      headers.set("CF-Connecting-IP", headers.get("x-vercel-forwarded-for") ?? "local");
      return await serveSnapshot(new Request(request, { headers }), store);
    } catch (error) {
      console.error("Portal storage unavailable", error instanceof Error ? error.name : "UnknownError");
      return new Response("The portal is temporarily unavailable. Please try again shortly.", {
        status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "10" },
      });
    }
  },
};
