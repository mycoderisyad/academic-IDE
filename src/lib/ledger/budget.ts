/**
 * Savant's 4M-token window is shared between input and output, and SubQ does
 * not publish a tokenizer. We estimate from characters and correct the ratio
 * with the real `usage.prompt_tokens` of every finished request.
 */

export const CONTEXT_WINDOW = 4_000_000;

/** Tokens kept free for reasoning + answer. Docs recommend max_tokens > 16,000. */
export const DEFAULT_OUTPUT_RESERVE = 100_000;

/** Starting guess until the first real measurement arrives. */
export const DEFAULT_CHARS_PER_TOKEN = 4;

export interface Calibration {
  charsPerToken: number;
  samples: number;
}

export function newCalibration(charsPerToken = DEFAULT_CHARS_PER_TOKEN): Calibration {
  return { charsPerToken, samples: 0 };
}

/** Fold one measured request into the running ratio (weighted by size). */
export function calibrate(c: Calibration, chars: number, promptTokens: number): Calibration {
  if (chars <= 0 || promptTokens <= 0) return c;
  const measured = chars / promptTokens;
  if (c.samples === 0) return { charsPerToken: measured, samples: 1 };
  const charsPerToken = (c.charsPerToken * c.samples + measured) / (c.samples + 1);
  return { charsPerToken, samples: c.samples + 1 };
}

export function estimateTokens(chars: number, c: Calibration = newCalibration()): number {
  return Math.ceil(chars / c.charsPerToken);
}

export interface Budget {
  estimatedInput: number;
  maxOutput: number;
  inputLimit: number;
  remaining: number;
  fits: boolean;
  /** 0..1 share of the window used by the input. */
  fill: number;
}

export function planBudget(
  chars: number,
  c: Calibration = newCalibration(),
  outputReserve = DEFAULT_OUTPUT_RESERVE,
): Budget {
  const estimatedInput = estimateTokens(chars, c);
  const inputLimit = CONTEXT_WINDOW - outputReserve;
  const remaining = inputLimit - estimatedInput;
  return {
    estimatedInput,
    maxOutput: outputReserve,
    inputLimit,
    remaining,
    fits: remaining >= 0,
    fill: estimatedInput / CONTEXT_WINDOW,
  };
}
