import { createHash } from 'node:crypto';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { availableCommands } from '../../capabilities/command-dispatch';
import { t } from '../../protocol/i18n';
import type { PermissionMode } from '../../protocol/agent';
import { confirmTool, declinedByUser, type ToolConfirmation } from './approve-tool';
import { permissionGates } from './policy';
import { sensitiveValue } from './credentials';

type DomainCall = { command: string; input?: object };

export function gateDomainCommands(
  tool: ToolDefinition,
  session: string,
  mode: PermissionMode,
): ToolDefinition {
  return {
    ...tool,
    async execute(id, input: DomainCall, signal, onUpdate, context) {
      const command = input.command === 'help' ? undefined : availableCommands().get(input.command);
      const effect = input.command === 'help' ? 'help' : command?.effect;
      const decision = permissionGates.domainCommand(mode, effect);
      if (decision === 'deny')
        return {
          content: [
            {
              type: 'text',
              text: 'This Nisyro command is unavailable in the current permission mode. Use read for files or nisyro help for available commands.',
            },
          ],
          details: { errorCode: 'PERMISSION_DENIED' },
          isError: true,
        };
      if (decision === 'never') return tool.execute(id, input, signal, onUpdate, context);
      const describe = (payload: unknown): ToolConfirmation => {
        const call = payload as DomainCall;
        const args = call.input ?? {};
        if (command?.confirmation) return command.confirmation(args);
        const parameters = JSON.stringify(args);
        const title = t('core.run_nisyro_action', { value0: call.command });
        const confirmation = {
          title,
          fields: [{ label: t('core.parameters'), value: parameters }],
        };
        if (sensitiveValue(parameters))
          return { ...confirmation, reason: t('core.permission_data') };
        if (effect === 'restrictedWrite')
          return { ...confirmation, reason: t('core.permission_effect') };
        if (effect === 'read')
          return {
            ...confirmation,
            grant: { keys: ['nisyro:read:' + call.command], label: title },
          };
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([call.command, effect, parameters]))
          .digest('hex');
        return {
          ...confirmation,
          grant: {
            keys: ['nisyro:call:' + fingerprint],
            label: t('core.permission_same_arguments', {
              value0: title,
              value1: fingerprint.slice(0, 8),
            }),
          },
        };
      };
      return confirmTool(tool, session, describe, declinedByUser).execute(
        id,
        input,
        signal,
        onUpdate,
        context,
      );
    },
  };
}
