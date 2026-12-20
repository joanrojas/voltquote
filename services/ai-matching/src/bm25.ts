import { tokenize } from "./normalize.js";

const BOILERPLATE_WEIGHT: Record<string, number> = {
  INTERRUPTOR: 0.15,
  INTERRUPTORES: 0.15,
  TERMOMAGNETICO: 0.12,
  TERMOMAGNETICOS: 0.12,
  TERMOMAG: 0.12,
  INT: 0.2,
  TERM: 0.2,
  CABLE: 0.35,
  CABLES: 0.35,
  CAB: 0.35,
  COBRE: 0.3,
  CU: 0.3,
  CONDUCTOR: 0.3,
  CONDUCTORES: 0.3,
  DE: 0.05,
  DEL: 0.05,
  LA: 0.05,
  EL: 0.05,
  LOS: 0.05,
  LAS: 0.05,
  PARA: 0.08,
  CON: 0.08,
  POR: 0.08,
  Y: 0.05,
  O: 0.05,
  UN: 0.08,
  UNA: 0.08,
  PZA: 0.2,
  PZ: 0.2,
  IN: 0.25,
  V: 0.25,
  VOLTS: 0.25,
  MATERIAL: 0.2,
  ELECTRICO: 0.2,
  ELECTRICA: 0.2,
};

export class Bm25Index {
  private docs: Array<{ id: string; tf: Map<string, number>; len: number }> = [];
  private df = new Map<string, number>();
  private avgLen = 0;
  private readonly k1 = 1.2;
  private readonly b = 0.75;

  add(id: string, text: string) {
    const tokens = tokenize(text);
    const tf = new Map<string, number>();
    for (const tok of tokens) tf.set(tok, (tf.get(tok) ?? 0) + 1);
    this.docs.push({ id, tf, len: tokens.length });
    for (const tok of tf.keys()) this.df.set(tok, (this.df.get(tok) ?? 0) + 1);
  }

  finalize() {
    const total = this.docs.reduce((a, d) => a + d.len, 0);
    this.avgLen = this.docs.length ? total / this.docs.length : 0;
  }

  search(query: string, limit = 30): Array<{ id: string; score: number }> {
    const qTokens = tokenize(query);
    const N = this.docs.length || 1;
    const scores: Array<{ id: string; score: number }> = [];
    for (const doc of this.docs) {
      let score = 0;
      for (const tok of qTokens) {
        const f = doc.tf.get(tok) ?? 0;
        if (!f) continue;
        const df = this.df.get(tok) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = f + this.k1 * (1 - this.b + this.b * (doc.len / (this.avgLen || 1)));
        const weight = BOILERPLATE_WEIGHT[tok] ?? 1;
        score += weight * idf * ((f * (this.k1 + 1)) / denom);
      }
      if (score > 0) scores.push({ id: doc.id, score });
    }
    scores.sort((a, b) => b.score - a.score);
    return scores.slice(0, limit);
  }
}
