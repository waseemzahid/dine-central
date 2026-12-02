/**
 * All money in Dine Central is an integer number of paisa (minor units).
 * Rs 450.00 === 45000. Never store or add money as floats.
 */
export type Paisa = number;

export function assertPaisa(value: number): asserts value is Paisa {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Money must be an integer number of paisa, got ${value}`);
  }
}

/** Parse a rupee amount typed by a person ("450", "450.5", "1,250.75") into paisa. */
export function rupeesToPaisa(input: string | number): Paisa {
  const text = String(input).replace(/,/g, '').trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) {
    throw new Error(`Not a valid rupee amount: "${input}"`);
  }
  const negative = text.startsWith('-');
  const [whole, frac = ''] = text.replace('-', '').split('.');
  const paisa = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return negative ? -paisa : paisa;
}

/** Format paisa for display: 45000 -> "Rs 450", 45050 -> "Rs 450.50". */
export function formatPaisa(paisa: Paisa, currency = 'Rs'): string {
  assertPaisa(paisa);
  const negative = paisa < 0;
  const abs = Math.abs(paisa);
  const whole = Math.floor(abs / 100).toLocaleString('en-PK');
  const frac = abs % 100;
  const body = frac === 0 ? whole : `${whole}.${String(frac).padStart(2, '0')}`;
  return `${negative ? '-' : ''}${currency} ${body}`;
}

/**
 * Percentage of an amount, rounded half-up to the nearest paisa.
 * Rates are basis points (1600 = 16.00%) so they stay integers too.
 */
export function percentOf(amount: Paisa, basisPoints: number): Paisa {
  assertPaisa(amount);
  assertPaisa(basisPoints);
  const raw = amount * basisPoints;
  const sign = raw < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(raw) + 5000) / 10000);
}

/**
 * Split an amount into `parts` shares that always add back to the exact total.
 * The leftover paisa go to the first shares: 1000 / 3 -> [334, 333, 333].
 */
export function splitEvenly(amount: Paisa, parts: number): Paisa[] {
  assertPaisa(amount);
  if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be a positive integer');
  const base = Math.trunc(amount / parts);
  const remainder = amount - base * parts;
  const step = remainder < 0 ? -1 : 1;
  return Array.from({ length: parts }, (_, i) => base + (i < Math.abs(remainder) ? step : 0));
}
