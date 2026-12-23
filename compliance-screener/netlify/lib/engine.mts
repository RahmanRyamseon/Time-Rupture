// Runs the browser's own matcher (public/sources.js) on the server, so there is
// one set of matching rules. Each call gives a separate engine with empty state.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bundled through included_files in netlify.toml; paths there start at the site folder.
const FILE = "public/sources.js";
const roots = [process.cwd(), process.env.LAMBDA_TASK_ROOT ?? "", join(import.meta.dirname ?? ".", "../..")];

let source = "";
function read(): string {
  for (const root of roots) {
    try { return readFileSync(join(root, FILE), "utf8"); } catch { /* try the next root */ }
  }
  throw new Error(`${FILE} is missing from the bundle`);
}

export type Kind = "sanctions" | "watch" | "pep";
export const KINDS: Kind[] = ["sanctions", "watch", "pep"];
export type Store = { norm(i: number): string; get(i: number): any; exact: any; token: any; phon: any; scan(word: string, start: boolean, max: number): number[]; scanIds(id: string, max: number): number[] };
export type Engine = {
  buildSanctions(): Promise<any>; buildPeps(): Promise<any>; buildWatch(): Promise<any>;
  match(name: string, min?: number): { sanctions: any; watch: any; pep: any };
  search(o: any): any;
  dump(kind: Kind): { rows: any[]; token: Map<string, number[]>; phon: Map<string, number[]> };
  mount(kind: Kind, store: Store, meta: any): void;
};

export function createEngine(): Engine {
  source ||= read();
  const window: any = {};
  new Function("window", source)(window);
  return window.Sources._engine;
}
