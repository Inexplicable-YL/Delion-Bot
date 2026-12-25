export function imageCeiling(text: string) {
  const found = /\bthe num of images? is larger than the limit:\s*(\d+)\b/i.exec(text);
  if (!found) return;
  const n = Number(found[1]);
  if (Number.isSafeInteger(n)) return n;
}
export function isLLMImageLimitMessage(text: string) {
  return (
    imageCeiling(text) !== undefined ||
    /too_many_images|image_limit_exceeded|image_too_large|number of images exceeds/i.test(text)
  );
}
export function isLLMMediaContentRejectionMessage(text: string) {
  return (
    /invalid params?[, :]+(?:\d{3}|[^\n]{0,90}image[^\n]{0,80})\s*\(2013\)/i.test(text) &&
    !/(?:context|payload) (?:length|limit|too large)/i.test(text)
  );
}
const patterns = {
  auth: /invalid[_ -]?(?:api[_ -]?)?key|unauthori[sz]ed|authentication_error|\b401\b/i,
  usage_limit: /quota|usage_limit|billing limit/i,
  credits_exhausted: /insufficient (?:funds|balance)|credits? exhausted/i,
  tpm_rate_limited: /tokens per minute|tpm limit/i,
  rate_limited: /rate[_ -]?limit|\b429\b|too many requests/i,
  content_filter: /content[_ -]?(?:filter|policy)|safety policy/i,
  bad_request: /invalid[_ -](?:argument|request)|bad request|\b40[0234]\b/i,
  timeout: /timed?[_ -]?out|\b(?:408|504)\b/i,
  network:
    /ECONN|EAI_AGAIN|UND_ERR_|socket hang up|network error|fetch failed|connection (?:reset|lost)|unexpected EOF/i,
  overloaded: /overloaded|capacity exhausted/i,
  server_error: /\b5\d\d\b|server_error|service unavailable/i,
  reply_loop: /repeated output/i,
};
export type LLMErrorReason = keyof typeof patterns | 'unknown';
export function classifyLLMError(text: string): LLMErrorReason {
  for (const [reason, regex] of Object.entries(patterns))
    if (regex.test(text.slice(0, 8192))) return reason as keyof typeof patterns;
  return 'unknown';
}
