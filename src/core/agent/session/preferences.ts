import { resolve } from 'node:path';
import { hostPorts } from '../../ports';
import {
  defaultSessionPreferences,
  type SessionPreferences,
} from '../../protocol/session-preferences';
import { t } from '../../protocol/i18n';
import {
  LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS,
  LLM_DEFAULT_REQUEST_TIMEOUT_MS,
  LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
} from '../../protocol/llm-models';
import { projectLocations, readPreferenceFile, userLocation } from './preference-file';
import {
  parsePreferences,
  environmentPreferences,
  sessionKeys,
  sessionVariable,
  timeoutVariables,
  type Values,
} from './preference-values';

function stored(key: string) {
  const record = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(key) as { value: string } | undefined;
  return record?.value;
}
function write(key: string, value: string) {
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(key, value);
}
function databasePreferences(raw: string | undefined) {
  return parsePreferences(raw === undefined ? '{}' : '{"session":' + raw + '}');
}

export function userPreferences() {
  const file = readPreferenceFile(userLocation());
  return parsePreferences(file.text ?? '{}');
}

export function runtimePreferences() {
  const file = userPreferences();
  const env = environmentPreferences(process.env);
  return {
    reminders: env.reminders ?? file.reminders ?? {},
    timeouts: { ...file.timeouts, ...env.timeouts },
    modelTimeouts: (id: string) => ({ ...file.modelTimeouts[id], ...env.modelTimeouts[id] }),
  };
}

export interface PreferenceInput {
  userData: string;
  projectRoot?: string;
  databaseValue?: string;
}
function resolvePreferences(projectId: string | null, inspect = false, input?: PreferenceInput) {
  const database = databasePreferences(input ? input.databaseValue : stored('session-preferences'));
  const session = { ...defaultSessionPreferences };
  const sources = new Map<keyof SessionPreferences, string>();
  function apply(layer: Values, source: string) {
    for (const key of Object.keys(layer.session) as (keyof SessionPreferences)[])
      sources.set(key, source);
    Object.assign(session, layer.session);
  }
  apply(database, 'database');
  const file = readPreferenceFile(userLocation(input?.userData));
  const user = parsePreferences(file.text ?? '{}');
  if (file.error) user.issues.push({ field: '$', reason: file.error });
  apply(user, 'user');
  const files = [{ ...file, active: file.text !== null, issues: user.issues }];
  const root =
    input?.projectRoot ??
    (projectId && (inspect || user.trustedProjects.size)
      ? hostPorts()
          .projects.local()
          .find((entry) => entry.id === projectId)?.path
      : undefined);
  if (root) {
    const trust = user.trustedProjects.get(resolve(root));
    for (const location of projectLocations(root)) {
      const expected = location.scope === 'local' ? trust?.local : trust?.project;
      if (!inspect && !expected) continue;
      const project = readPreferenceFile(location);
      const active = !!expected && expected.toLowerCase() === project.revision;
      if (!inspect && !active) continue;
      const values = parsePreferences(project.text ?? '{}', true);
      if (project.error) values.issues.push({ field: '$', reason: project.error });
      const enabled = active && !values.issues.length;
      if (enabled) apply(values, project.scope);
      files.push({ ...project, active: enabled, issues: values.issues });
    }
  }
  const environment = environmentPreferences(process.env);
  apply(environment, 'environment');
  return { session, sources, files, environment, database, user };
}

export function sessionPreferences(projectId: string | null = null) {
  return resolvePreferences(projectId).session;
}

export function saveSessionPreferences(patch: Partial<SessionPreferences>) {
  const { sources, database } = resolvePreferences(null);
  for (const key of Object.keys(patch) as (keyof SessionPreferences)[]) {
    const source = sources.get(key);
    if (source === 'user' || source === 'environment')
      throw new Error(
        t('settings.config_override', {
          field: source === 'user' ? 'session.' + key : sessionVariable(key),
        }),
      );
  }
  write('session-preferences', JSON.stringify({ ...database.session, ...patch }));
  return sessionPreferences();
}

export function inspectPreferences(projectId: string | null, input?: PreferenceInput) {
  const { session, sources, files, environment, database, user } = resolvePreferences(
    projectId,
    true,
    input,
  );
  const defaults = {
    firstEventMs: LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS,
    idleMs: LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    requestMs: LLM_DEFAULT_REQUEST_TIMEOUT_MS,
  };
  const timeouts = (Object.keys(timeoutVariables) as (keyof typeof timeoutVariables)[]).map(
    (key) => ({
      key: `timeouts.${key}` as const,
      variable: timeoutVariables[key],
      source: environment.timeouts[key] ? 'environment' : user.timeouts[key] ? 'user' : 'default',
      value: String(environment.timeouts[key] ?? user.timeouts[key] ?? defaults[key]),
    }),
  );
  return {
    files,
    issues: [...database.issues, ...environment.issues],
    fields: [
      ...sessionKeys.map((key) => ({
        key,
        variable: sessionVariable(key),
        source: sources.get(key) ?? 'default',
        value: JSON.stringify(session[key]),
      })),
      ...timeouts,
    ],
  };
}
