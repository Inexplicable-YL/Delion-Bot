import { hostPorts } from '../../ports';

export function textTokens(text: string, modelId?: string) {
  return (
    hostPorts().tokenizer.counter(modelId)?.count(text) ??
    Math.ceil((text.length + extraTokenUnits(text)) / 4)
  );
}

type Density = {
  ascii: number;
  digits: number;
  runs: number;
  punctuation: number;
  breaks: number;
  nonAscii: number;
  supplementary: number;
  utf8: number;
};

function density(value: string) {
  const result: Density = {
    ascii: 0,
    digits: 0,
    runs: 0,
    punctuation: 0,
    breaks: 0,
    nonAscii: 0,
    supplementary: 0,
    utf8: Buffer.byteLength(value),
  };
  let last = 0;
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit > 127) {
      result.nonAscii++;
      if (
        unit >= 0xd800 &&
        unit <= 0xdbff &&
        value.charCodeAt(index + 1) >= 0xdc00 &&
        value.charCodeAt(index + 1) <= 0xdfff
      ) {
        index++;
        result.supplementary++;
      }
      last = 0;
      continue;
    }
    result.ascii++;
    if (unit === 32 || unit === 9 || unit === 13 || unit === 10) {
      if (unit === 10) result.breaks++;
      last = 0;
      continue;
    }
    const digit = unit >= 48 && unit <= 57;
    const letter = (unit >= 65 && unit <= 90) || (unit >= 97 && unit <= 122);
    const current = digit ? 1 : letter ? 2 : 3;
    if (current !== last) result.runs++;
    if (digit) result.digits++;
    if (!letter && !digit) result.punctuation++;
    last = current;
  }
  return result;
}

export function extraTokenUnits(value: string) {
  if (value.length < 256) return Buffer.byteLength(value) - value.length;
  const profile = density(value);
  const baseline = profile.utf8 - value.length;
  const symbols = profile.nonAscii + profile.supplementary;
  const multibyte = Math.max(0, 4 * symbols - (profile.utf8 - profile.ascii));
  const numeric = Math.max(0, (profile.digits * 4) / 3 - profile.digits);
  const dense = Math.max(
    0,
    profile.runs * 2 + profile.punctuation + profile.breaks - profile.ascii,
  );
  return baseline + multibyte + Math.ceil(Math.max(numeric, dense));
}

export function projectionCost(text: string, modelId?: string) {
  const counter = hostPorts().tokenizer.counter(modelId);
  const bytes = Buffer.byteLength(text);
  return counter ? Math.max(Math.ceil(bytes / 12), counter.count(text)) : Math.ceil(bytes / 4);
}

export function fitTokenExcerpt<T>(
  limit: number,
  render: (bytes: number) => T,
  cost: (value: T) => number,
) {
  let bytes = Math.max(0, limit * 4);
  for (let pass = 0; pass < 3; pass++) {
    const excerpt = render(bytes);
    const used = cost(excerpt);
    if (used <= limit) return excerpt;
    bytes = Math.floor((bytes * limit) / used);
  }
  return render(Math.max(0, limit));
}
