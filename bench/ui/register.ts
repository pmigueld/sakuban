export async function registerUiBenchmarks(): Promise<void> {
  const { registerColumnsBenchmarks } = await import('./columns.bench.tsx');
  const { registerContentsBenchmarks } = await import('./contents.bench.tsx');
  const { registerDocumentBenchmarks } = await import('./document.bench.tsx');
  const { registerRunsBenchmarks } = await import('./runs.bench.tsx');
  registerColumnsBenchmarks();
  registerContentsBenchmarks();
  registerDocumentBenchmarks();
  registerRunsBenchmarks();
}

export async function uiSampleSummary(): Promise<string> {
  const { sampleSummary } = await import('./harness.tsx');
  return sampleSummary();
}
