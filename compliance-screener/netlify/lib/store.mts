import type { Kind } from "./engine.mts";
import { FORMAT } from "./snapshot.mts";

// Site-wide, so the index outlives a deploy.
const store = async () => (await import("@netlify/blobs")).getStore("screening-index");

export const save = async (kind: Kind, data: Buffer) =>
  void (await (await store()).set(kind, new Blob([new Uint8Array(data)]), { metadata: { builtAt: Date.now(), format: FORMAT } }));
// 0 when there is none, or when it was packed by an older version of this code
export const builtAt = async (kind: Kind): Promise<number> => {
  const meta = (await (await store()).getMetadata(kind))?.metadata;
  return meta?.format === FORMAT ? Number(meta.builtAt) : 0;
};
// One build of a kind at a time. A build that failed or was killed keeps its lock
// for 15 minutes, the longest a background function may run.
export async function lock(kind: Kind): Promise<boolean> {
  const s = await store(), key = `${kind}-building`, held = await s.getMetadata(key);
  if (held && Date.now() - Number(held.metadata.at) < 15 * 60_000) return false;
  const metadata = { at: Date.now() };
  return (await s.set(key, "1", held ? { metadata, onlyIfMatch: held.etag! } : { metadata, onlyIfNew: true })).modified;
}
export const unlock = async (kind: Kind) => (await store()).delete(`${kind}-building`);
// null when the stored copy still matches `etag`
export async function load(kind: Kind, etag?: string): Promise<{ data: Uint8Array; etag?: string } | null> {
  const got = await (await store()).getWithMetadata(kind, { type: "arrayBuffer", etag });
  if (!got) throw new Error(`${kind} index has not been built yet`);
  return got.data ? { data: new Uint8Array(got.data), etag: got.etag } : null;
}
