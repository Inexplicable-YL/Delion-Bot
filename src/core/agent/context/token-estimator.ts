import type { TextCounter } from '../../ports';

const maxExactRunChars = 4_096;
const maxSymbolRunChars = 256;

const CJK_PATTERN =
  /[\u{3000}-\u{303F}\u{3040}-\u{30FF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}\u{FF00}-\u{FFEF}\u{AC00}-\u{D7AF}\u{20000}-\u{2FA1F}]/u;

const classSpace = 1;
const classLetter = 2;
const classNumber = 3;
const classMark = 4;
const classSymbol = 5;

const whitespace = /\s/u;
const unicodeLetter = /\p{L}/u;
const unicodeNumber = /\p{N}/u;
const unicodeMark = /\p{M}/u;

let bmpClasses: Uint8Array | undefined;

function classifyUnicodeCharacter(character: string): number {
  if (whitespace.test(character)) return classSpace;
  if (unicodeLetter.test(character)) return classLetter;
  if (unicodeNumber.test(character)) return classNumber;
  if (unicodeMark.test(character)) return classMark;
  return classSymbol;
}

function classifyCharacter(character: string): number {
  const codePoint = character.codePointAt(0) ?? 0;
  if (codePoint > 0xffff) return classifyUnicodeCharacter(character);
  bmpClasses ??= new Uint8Array(0x1_0000);
  const cached = bmpClasses[codePoint] ?? 0;
  if (cached !== 0) return cached;
  const charClass = classifyUnicodeCharacter(character);
  bmpClasses[codePoint] = charClass;
  return charClass;
}

function pieceClassOf(charClass: number, previousPieceClass: number): number {
  if (charClass !== classMark) return charClass;
  return previousPieceClass === classSymbol ? classSymbol : classLetter;
}

function maxRunLength(pieceClass: number): number {
  if (pieceClass === classNumber) return Number.POSITIVE_INFINITY;
  if (pieceClass === classLetter) return maxExactRunChars;
  return maxSymbolRunChars;
}

function boundedSegments(text: string): string[] {
  const segments: string[] = [];
  let segmentStart = 0;
  let offset = 0;
  let pieceClass = 0;
  let runLength = 0;
  for (const character of text) {
    const charClass = classifyCharacter(character);
    const nextPieceClass = pieceClassOf(charClass, pieceClass);
    runLength = nextPieceClass === pieceClass ? runLength + 1 : 1;
    pieceClass = nextPieceClass;
    if (runLength > maxRunLength(pieceClass)) {
      segments.push(text.slice(segmentStart, offset));
      segmentStart = offset;
      runLength = 1;
    }
    offset += character.length;
  }
  segments.push(text.slice(segmentStart));
  return segments;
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

function hasWideText(value: string) {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint > 0x7f && (codePoint > 0xffff || CJK_PATTERN.test(character))) return true;
  }
  return false;
}

function wideTokenUnits(value: string) {
  let units = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint > 0xffff || CJK_PATTERN.test(character)) units += 4;
    else if (codePoint === 10 || codePoint === 13) units += 4;
    else if (codePoint >= 0x80) units += 2;
    else if (codePoint === 32 || codePoint === 9) units += 1;
    else if (codePoint >= 48 && codePoint <= 57) units += 4 / 3;
    else if ((codePoint >= 65 && codePoint <= 90) || (codePoint >= 97 && codePoint <= 122))
      units += 1;
    else units += 2;
  }
  return Math.ceil(units / 4);
}

export function fallbackTextTokens(text: string) {
  if (!text) return 0;
  if (hasWideText(text)) return wideTokenUnits(text);
  return Math.ceil((text.length + extraTokenUnits(text)) / 4);
}

export function countTokens(counter: TextCounter | undefined, text: string) {
  if (!text) return 0;
  if (!counter) return fallbackTextTokens(text);
  const segments = boundedSegments(text);
  let tokens = 0;
  try {
    for (const segment of segments) {
      const count = counter.count(segment);
      if (!Number.isSafeInteger(count) || count < 0) return fallbackTextTokens(text);
      tokens += count;
    }
  } catch {
    return fallbackTextTokens(text);
  }
  return tokens;
}
