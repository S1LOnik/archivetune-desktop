const numberFormat = new Intl.NumberFormat('en');
const pluralRules = new Intl.PluralRules('en');

export function formatCount(count: number, one: string, other = `${one}s`, many?: string): string {
  const form = pluralRules.select(count);
  return `${numberFormat.format(count)} ${form === 'one' ? one : (many ?? other)}`;
}

export function trackCount(count: number): string {
  return formatCount(count, 'track', 'tracks');
}

export const REPEAT_LABELS = {
  none: 'Off',
  all: 'All',
  one: 'One',
} as const;
