// A compact prebuilt index. As plain objects the lists need about 500 MB, too
// much for a function; here names and rows stay in buffers and are read on demand.
import { gzipSync, gunzipSync } from "node:zlib";
import { createEngine, type Kind, type Store } from "./engine.mts";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const u32 = (a: ArrayLike<number>) => { const t = Uint32Array.from(a); return Buffer.from(t.buffer, t.byteOffset, t.byteLength); };

function strings(n: number, at: (i: number) => string): [Buffer, Buffer] {
  const parts: Buffer[] = [], ends = new Uint32Array(n + 1);
  for (let i = 0, off = 0; i < n; i++) { const b = Buffer.from(at(i)); parts.push(b); off += b.length; ends[i + 1] = off; }
  return [Buffer.concat(parts), u32(ends)];
}
function postings(m: Map<string, number[]>): [Buffer, Buffer, Buffer] {
  const ends = new Uint32Array(m.size + 1);
  let n = 0, total = 0;
  for (const v of m.values()) { total += v.length; ends[++n] = total; }
  const ids = new Uint32Array(total);
  let off = 0;
  for (const v of m.values()) { ids.set(v, off); off += v.length; }
  return [Buffer.from([...m.keys()].join("\n")), u32(ends), u32(ids)];
}

export function encode(kind: Kind, { rows, token, phon }: ReturnType<ReturnType<typeof createEngine>["dump"]>, meta: any): Buffer {
  // list names repeat on every row, so rows carry positions in this table
  const table = new Map<string, number>(), programs = new Map<string, number>();
  const at = (m: Map<string, number>) => (s: string) => { let i = m.get(s); if (i === undefined) m.set(s, (i = m.size)); return i; };
  const ref = at(table), program = at(programs);
  const pack = (e: any) => kind === "pep"
    ? [e.name, e.lists.map(ref), e.country]
    : [e.name, e.lists.map(ref), e.listCodes.map(ref), ref(e.authority), ref(e.jurisdiction), e.programs.map(program), ref(e.type), e.country];
  const sorted = Uint32Array.from(rows.keys()).sort((a, b) => cmp(rows[a].n, rows[b].n));
  const sections = [
    ...strings(rows.length, (i) => rows[i].n), ...strings(rows.length, (i) => JSON.stringify(pack(rows[i]))),
    u32(sorted), ...postings(token), ...postings(phon),
  ];
  const texts = [...programs.keys()];
  sections.push(...strings(texts.length, (i) => texts[i]));
  const head = Buffer.from(JSON.stringify({ v: 1, kind, meta, table: [...table.keys()], rows: rows.length, sizes: sections.map((s) => s.length) }));
  return gzipSync(Buffer.concat([u32([head.length]), head, ...sections]), { level: 6 });
}

export function decode(gz: Uint8Array): { kind: Kind; meta: any; store: Store } {
  const buf = gunzipSync(gz);
  const headLen = buf.readUInt32LE(0);
  const head = JSON.parse(buf.toString("utf8", 4, 4 + headLen));
  let at = 4 + headLen;
  const sec: Buffer[] = head.sizes.map((n: number) => buf.subarray(at, (at += n)));
  // copied, because a typed array must start on a 4-byte boundary
  const nums = (b: Buffer) => new Uint32Array(new Uint8Array(b).buffer);
  const names = sec[0], nameEnds = nums(sec[1]), rows = sec[2], rowEnds = nums(sec[3]), sorted = nums(sec[4]);
  const programs = sec[11], programEnds = nums(sec[12]);
  const { table, kind, meta } = head;

  const norm = (i: number) => names.toString("utf8", nameEnds[i], nameEnds[i + 1]);
  const get = (i: number) => {
    const r = JSON.parse(rows.toString("utf8", rowEnds[i], rowEnds[i + 1])), n = norm(i), lists = r[1].map((x: number) => table[x]);
    return kind === "pep" ? { n, name: r[0], lists, country: r[2] }
      : { n, name: r[0], source: lists[0], lists, listCodes: r[2].map((x: number) => table[x]), authority: table[r[3]], jurisdiction: table[r[4]], programs: r[5].map((x: number) => programs.toString("utf8", programEnds[x], programEnds[x + 1])), type: table[r[6]], country: r[7] };
  };
  const find = (q: string): number | undefined => {
    let lo = 0, hi = sorted.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, c = cmp(norm(sorted[mid]), q);
      if (!c) return sorted[mid];
      if (c < 0) lo = mid + 1; else hi = mid - 1;
    }
  };
  const map = (k: number) => {
    const ends = nums(sec[k + 1]), ids = nums(sec[k + 2]), pos = new Map<string, number>();
    if (sec[k].length) sec[k].toString("utf8").split("\n").forEach((t, i) => pos.set(t, i));
    return { get: (t: string) => { const i = pos.get(t); return i === undefined ? undefined : ids.subarray(ends[i], ends[i + 1]); } };
  };
  return { kind, meta, store: { norm, get, exact: { has: (q: string) => find(q) !== undefined, get: find }, token: map(5), phon: map(8) } };
}

// Download every list of one kind and pack it. Refuses to build an index that
// lacks a core list: the previous one, which has it, stays in use.
export async function build(kind: Kind): Promise<Buffer> {
  const engine = createEngine();
  const meta = kind === "pep" ? { ...(await engine.buildPeps()), retrievedAt: Date.now() } : await engine.buildSanctions();
  if (!meta.loaded) throw new Error(`${kind}: no list could be downloaded`);
  if (meta.coreMissing?.length) throw new Error(`${kind}: core list missing: ${meta.coreMissing.join(", ")}`);
  return encode(kind, engine.dump(kind), meta);
}
