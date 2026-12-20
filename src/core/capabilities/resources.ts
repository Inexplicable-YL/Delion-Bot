import { t as i18nT } from '../protocol/i18n';
import { LocalizedError } from '../errors';

export interface ResourceResolver<Ref extends { type: string } = { type: string }> {
  read(ref: Ref, offset: number, limit: number): Promise<unknown>;
  path?(ref: Ref): Promise<string>;
  withFile?<T>(ref: Ref, consume: (path: string) => Promise<T> | T): Promise<T>;
}

const resolvers = new Map<string, ResourceResolver>();

export function registerResourceResolver<Ref extends { type: string }>(
  type: Ref['type'],
  resolver: ResourceResolver<Ref>,
): void {
  resolvers.set(type, resolver as ResourceResolver);
}

export function resourceResolver(type: string): ResourceResolver {
  const resolver = resolvers.get(type);
  if (!resolver)
    throw new LocalizedError(
      `Cannot read resources of type "${type}": the feature is not enabled in this build.`,
      i18nT('core.unable_to_read_resource', { value0: type }),
    );
  return resolver;
}
