export const MIN_DENOISING_STRENGTH = 0.01
export const DEFAULT_DENOISING_STRENGTH = 0.75

export function normalizeDenoisingStrength(value: unknown): number {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !value.trim())
  ) {
    return DEFAULT_DENOISING_STRENGTH
  }
  const strength = Number(value)
  return Number.isFinite(strength)
    ? Math.min(1, Math.max(MIN_DENOISING_STRENGTH, strength))
    : DEFAULT_DENOISING_STRENGTH
}
