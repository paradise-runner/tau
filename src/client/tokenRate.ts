// Rough streaming speed: ~4 characters per token is the usual fallback when no tokenizer is available.
export function tokensPerSecond(chars: number, elapsedMs: number): number | null {
  if (!(chars > 0) || !(elapsedMs >= 250)) return null;
  return chars / 4 / (elapsedMs / 1000);
}

export function formatTokenRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate) || rate <= 0) return "";
  return rate >= 100 ? `${Math.round(rate)} tok/s` : `${rate.toFixed(1)} tok/s`;
}
