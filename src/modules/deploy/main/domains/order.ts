export function inBindingOrder(domains: string[], previous: string[] = []) {
  const current = new Set(domains);
  return [...new Set([...previous.filter((domain) => current.has(domain)), ...current])];
}
