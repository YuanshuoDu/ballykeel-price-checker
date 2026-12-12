import { expect, it, vi } from "vitest";
import { BlobNotFoundError, get, head, put } from "@vercel/blob";
import handler from "../api/portal";

vi.mock("@vercel/blob", async (importOriginal) => ({
  ...await importOriginal<typeof import("@vercel/blob")>(),
  get: vi.fn(),
  head: vi.fn(),
  put: vi.fn(),
}));

it("uses the storage version for writes even if the download has a different HTTP ETag", async () => {
  const origin = "https://portal.example";
  const login = (email: string) => handler.fetch(new Request(origin + "/login", {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams({ email, password: "BallykeelDemo2026!" }),
  }));
  vi.mocked(head).mockRejectedValueOnce(new BlobNotFoundError());
  expect((await login("staff@ballykeel.example")).status).toBe(303);
  const data = vi.mocked(put).mock.calls[0][1] as Buffer;
  expect(put).toHaveBeenCalledWith(expect.any(String), data, expect.objectContaining({
    access: "private", allowOverwrite: false,
  }));
  vi.mocked(head).mockResolvedValueOnce({ etag: '"stored"' } as Awaited<ReturnType<typeof head>>);
  vi.mocked(get).mockResolvedValueOnce({
    statusCode: 200,
    stream: new Response(data).body!,
    blob: { etag: 'W/"download"' },
  } as Awaited<ReturnType<typeof get>>);
  expect((await login("lee@demo.example")).status).toBe(303);
  expect(put).toHaveBeenLastCalledWith(expect.any(String), expect.any(Buffer), expect.objectContaining({
    access: "private", ifMatch: '"stored"', allowOverwrite: true,
  }));
});
