export const SOURCE_DIR: string;
export const TARGET_DIR: string;
export const HANDWRITTEN: string[];

export interface Rule {
  description: string;
  paths: string[];
  body: string;
}

/** Cada lista traz caminhos dentro de `.cursor/rules/`. */
export interface Comparison {
  missing: string[];
  outdated: string[];
  orphans: string[];
  unlisted: string[];
  absent: string[];
  expected: Map<string, string>;
}

export function parseRule(text: string, file: string): Rule;
export function renderMdc(name: string, rule: Rule): string;
export function compare(root: string): Comparison;
export function sync(root: string): Comparison;
export function problems(comparison: Comparison): string[];
