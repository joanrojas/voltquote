import { tokenize } from "./normalize.js";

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
        score += idf * ((f * (this.k1 + 1)) / denom);
      }
      if (score > 0) scores.push({ id: doc.id, score });
    }
    scores.sort((a, b) => b.score - a.score);
    return scores.slice(0, limit);
  }
}
