export function measuredMs(sample: () => number | Promise<number>): () => any {
  const manual = { budget: 'real', manual: async () => (await sample()) * 1e6 };
  return manual as unknown as () => any;
}
