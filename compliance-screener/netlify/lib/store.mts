import type { Kind } from "./engine.mts";

// Site-wide, so the index outlives a deploy.
const store = async () => (await import("@netlify/blobs")).getStore("screening-index");

export const save = async (kind: Kind, data: Buffer) =>
  void (await (await store()).set(kind, new Blob([new Uint8Array(data)]), { metadata: { builtAt: Date.now() } }));
export const builtAt = async (kind: Kind): Promise<number> =>
  Number((await (await store()).getMetadata(kind))?.metadata.builtAt ?? 0);
// null when the stored copy still matches `etag`
export async function load(kind: Kind, etag?: string): Promise<{ data: Uint8Array; etag?: string } | null> {
  const got = await (await store()).getWithMetadata(kind, { type: "arrayBuffer", etag });
  if (!got) throw new Error(`${kind} index has not been built yet`);
  return got.data ? { data: new Uint8Array(got.data), etag: got.etag } : null;
}
