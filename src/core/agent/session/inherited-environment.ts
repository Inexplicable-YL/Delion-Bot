export const credentialVariable = /KEY|PASSWORD|SECRET|TOKEN|CREDENTIAL|AUTHORIZATION/i;
const managedVariable =
  /^(?:ELECTRON_|NODE_CHANNEL_|NISYRO_(?:KEY_|APP_|SESSION_|LLM_|HOOK|PPTX_|SYSTEM_REMINDERS$|DATA_DIR$|PROFILE$|CONFIG_FILE$|DEV_URL$|TELEMETRY_URL$|FEEDBACK_URL$|ASKPASS_PIPE$))/i;

export function inheritedEnvironment(source: NodeJS.ProcessEnv) {
  return Object.fromEntries(
    Object.entries(source).filter((pair): pair is [string, string] => {
      const [name, value] = pair;
      return value !== undefined && !managedVariable.test(name) && !credentialVariable.test(name);
    }),
  );
}
