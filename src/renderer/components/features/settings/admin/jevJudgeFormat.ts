export function formatCostUsd(value: number | string): string {
  return `$${Number(value).toFixed(4)}`;
}

export function formatCalls(value: number | string): string {
  return Number(value).toLocaleString('en-US');
}
