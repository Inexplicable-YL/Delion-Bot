import {
  classifyLLMError,
  isLLMImageLimitMessage,
  isLLMMediaContentRejectionMessage,
} from './llm-error-classifier';
export function summarizeProviderError(text: string) {
  const sample = text.slice(0, 8192);
  return {
    kind: classifyLLMError(sample),
    imageLimit: isLLMImageLimitMessage(sample),
    mediaRejected: isLLMMediaContentRejectionMessage(sample),
    length: text.length,
  };
}
