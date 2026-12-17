import { init, parse, ImportType } from 'es-module-lexer';

export async function scriptImports(source: string) {
  await init;
  const [imports] = parse(source);
  return imports.flatMap(({ t, n }) => (t === ImportType.Static && n ? [n] : []));
}
