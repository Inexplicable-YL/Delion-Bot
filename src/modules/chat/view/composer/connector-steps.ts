import { t as i18nT } from '../../../../core/protocol/i18n';
import type { ConnectorApp } from '../../../connectors/view';

export const composioToolPrefix = 'mcp_Composio_';
export const pipedreamToolPrefix = 'mcp_Pipedream_';

export function isConnectorTool(name: string) {
  return name.startsWith(composioToolPrefix) || name.startsWith(pipedreamToolPrefix);
}

export type ConnectorStep = {
  doing: string;
  done: string;
  target: string;
  apps: ConnectorApp[];
};

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strings(values: unknown[]): string[] {
  return values.filter((value): value is string => typeof value === 'string' && value !== '');
}

export function connectorAppOf(slug: string, catalog: readonly ConnectorApp[]) {
  const lower = slug.toLowerCase();
  return catalog
    .filter((app) => lower === app.slug || lower.startsWith(`${app.slug}_`))
    .sort((a, b) => b.slug.length - a.slug.length)[0];
}

function appsOf(slugs: string[], catalog: readonly ConnectorApp[]) {
  return [
    ...new Set(
      slugs.map((slug) => connectorAppOf(slug, catalog)).filter((app) => app !== undefined),
    ),
  ];
}

function readable(slug: string) {
  return slug.toLowerCase().replaceAll(/[_-]/g, ' ').trim();
}

function actionOf(slug: string, catalog: readonly ConnectorApp[]) {
  const app = connectorAppOf(slug, catalog);
  return readable(app ? slug.slice(app.slug.length + 1) : slug);
}

export function connectorStep(
  name: string,
  input: unknown,
  catalog: readonly ConnectorApp[],
): ConnectorStep {
  if (name.startsWith(pipedreamToolPrefix)) {
    const tool = name.slice(pipedreamToolPrefix.length);
    const app = connectorAppOf(tool, catalog);
    const label = app ? ` ${app.name}` : i18nT('chat.connector');
    return {
      doing: i18nT('chat.using', { value0: label }),
      done: i18nT('chat.use', { value0: label }),
      target: actionOf(tool, catalog),
      apps: app ? [app] : [],
    };
  }
  const tool = name.slice(composioToolPrefix.length);
  switch (tool) {
    case 'COMPOSIO_SEARCH_TOOLS': {
      const useCases = strings([
        ...list(field(input, 'queries')).map((query) => field(query, 'use_case')),
        field(input, 'use_case'),
      ]);
      return {
        doing: i18nT('chat.looking_for_connector_tools'),
        done: i18nT('chat.find_connector_tools'),
        target: useCases.join('；'),
        apps: [],
      };
    }
    case 'COMPOSIO_MULTI_EXECUTE_TOOL': {
      const slugs = strings(list(field(input, 'tools')).map((item) => field(item, 'tool_slug')));
      const apps = appsOf(slugs, catalog);
      const names = apps.length
        ? ` ${apps.map((app) => app.name).join('、')}`
        : i18nT('chat.connector');
      return {
        doing: i18nT('chat.using', { value0: names }),
        done: i18nT('chat.use', { value0: names }),
        target: slugs.map((slug) => actionOf(slug, catalog)).join('、'),
        apps,
      };
    }
    case 'COMPOSIO_MANAGE_CONNECTIONS': {
      const apps = appsOf(strings(list(field(input, 'toolkits'))), catalog);
      return {
        doing: i18nT('chat.managing_connection'),
        done: i18nT('chat.manage_connections'),
        target: apps.map((app) => app.name).join('、'),
        apps,
      };
    }
    case 'COMPOSIO_GET_TOOL_SCHEMAS': {
      const slugs = strings(list(field(input, 'tool_slugs')));
      return {
        doing: i18nT('chat.reading_tool_description'),
        done: i18nT('chat.read_tool_description'),
        target: slugs.map((slug) => actionOf(slug, catalog)).join('、'),
        apps: appsOf(slugs, catalog),
      };
    }
    default:
      return {
        doing: i18nT('chat.connector_in_use'),
        done: i18nT('chat.use_connectors'),
        target: readable(tool),
        apps: [],
      };
  }
}
