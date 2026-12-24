export const BUDGET_FILE: string;
export const LIMITS: Record<string, [id: string, label: string, extra?: string]>;

export interface Limit {
  teto: number;
  modo: "aviso" | "falha";
  motivo: string;
}

export interface Budget {
  bytesPorToken: number;
  camadas: string[];
  fixo: Limit & { arquivos: string[] };
  partilha: Omit<Limit, "teto"> & { teto: Record<string, number> };
  semMapa: Limit & { limiteBytes: number };
  arquivoGrande: Limit & { limiteBytes: number };
  [key: string]: unknown;
}

export interface Sized {
  file: string;
  bytes: number;
}

export interface Measurement {
  fileCount: number;
  srcCount: number;
  srcWithRule: number;
  fixed: { files: Sized[]; unscopedRules: Sized[]; skills: number; total: number };
  rules: (Sized & { name: string; body: number; paths: string[]; largestItem: number })[];
  skills: { file: string; name: string; description: number; listed: number; body: number }[];
  load: { file: string; rules: string[]; bytes: number }[];
  combos: { rules: string; bytes: number; files: number; example: string }[];
  deadGlobs: { rule: string; glob: string }[];
  multiDomain: { file: string; rules: string[] }[];
  index: {
    bytes: number;
    rows: { line: number; bytes: number }[];
    missing: { line: number; path: string }[];
    codePaths: { line: number; path: string }[];
  };
  context: { count: number; total: number; files: Sized[] };
  status: number;
  noMap: Sized[];
  large: Sized[];
  cursor: { files: Sized[]; total: number };
}

export interface Evaluated {
  id: string;
  key: string;
  label: string;
  mode: "aviso" | "falha";
  ceiling: number | Record<string, number>;
  current: number | number[];
  violations: { target: string; value?: number; ceiling: number; excess: number }[];
}

export interface Result {
  bytesPorToken: number;
  measurement: Measurement;
  limits: Evaluated[];
  failed: Evaluated[];
}

export function measureBytes(text: string): number;
export function readFrontmatter(text: string): {
  data: Record<string, string | string[] | undefined>;
  body: string;
};
export function globToRegExp(glob: string): RegExp;
export function matchesGlob(file: string, glob: string): boolean;
export function listFiles(root: string): string[];
export function expandImports(
  entries: string[],
  files: Set<string>,
  read: (file: string) => string,
): string[];
export function measure(root: string, budget: Budget): Measurement;
export function loadBudget(root: string): Budget;
export function evaluate(budget: Budget, measurement: Measurement): Evaluated[];
export function run(root: string): Result;
export function formatReport(result: Result): string;
