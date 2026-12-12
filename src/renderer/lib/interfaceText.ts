export const INTERFACE_LOCALE = 'en';

const numberFormat = new Intl.NumberFormat(INTERFACE_LOCALE);
const pluralRules = new Intl.PluralRules(INTERFACE_LOCALE);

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
