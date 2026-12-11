import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardDocumentListIcon,
  KeyIcon,
  ShieldCheckIcon,
  ShieldExclamationIcon,
} from '@heroicons/react/24/outline';
import { useRef, useState, type ComponentType, type SVGProps } from 'react';
import { permissionModeSchema, type PermissionMode } from '../../../../core/protocol/agent';
import { PromptInputTrigger } from '../../../../ui/agent/PromptInput';
import { cn } from '../../../../ui/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { PermissionGrantsDialog } from '../permission/PermissionGrantsDialog';

const permissions = {
  plan: {
    label: '计划模式',
    detail: '探索并制定计划，经你批准后进入自动批准。',
    icon: ClipboardDocumentListIcon,
  },
  approval: {
    label: '请求批准',
    detail: '联网、连接器和有副作用的操作逐次批准。',
    icon: ShieldCheckIcon,
  },
  'auto-approval': {
    label: '自动批准',
    detail: '自动允许读取、联网、工作目录内增改、连接器和应用内操作；删除与根外修改须批准。',
    icon: BoltIcon,
  },
  full: {
    label: '完全访问',
    detail: '使用当前用户的文件、终端和网络权限。',
    icon: ShieldExclamationIcon,
  },
} satisfies Record<
  PermissionMode,
  { label: string; detail: string; icon: ComponentType<SVGProps<SVGSVGElement>> }
>;

export function ChatPermissionPicker({
  mode,
  sessionId,
  onSelect,
  side,
}: {
  mode: PermissionMode;
  sessionId?: string | null;
  onSelect: (mode: PermissionMode) => void;
  side: 'top' | 'bottom';
}) {
  const { defer, onCloseAutoFocus } = useAfterMenuClose();
  const trigger = useRef<HTMLButtonElement>(null);
  const [align, setAlign] = useState<'start' | 'end'>('end');
  const [grantsOpen, setGrantsOpen] = useState(false);
  const ModeIcon = permissions[mode].icon;
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        const button = trigger.current;
        if (!open || !button?.parentElement) return;
        const own = button.getBoundingClientRect();
        const row = button.parentElement.getBoundingClientRect();
        setAlign(own.left + own.width / 2 < row.left + row.width / 2 ? 'start' : 'end');
      }}
    >
      <DropdownMenuTrigger asChild>
        <PromptInputTrigger
          ref={trigger}
          aria-label="Agent 权限"
          className={cn('text-ui-callout', mode === 'full' && 'text-warning hover:text-warning')}
          data-slot="composer-permission"
          title={permissions[mode].label}
        >
          <ModeIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{permissions[mode].label}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
        </PromptInputTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} onCloseAutoFocus={onCloseAutoFocus} side={side}>
        {permissionModeSchema.options.map((value) => {
          const ItemIcon = permissions[value].icon;
          return (
            <DropdownMenuItem
              key={value}
              aria-checked={value === mode}
              className={cn(
                'focus:bg-hover data-[highlighted]:bg-hover',
                value === 'full' && 'text-warning',
              )}
              onSelect={() => defer(() => onSelect(value))}
              role="menuitemradio"
              title={permissions[value].detail}
            >
              <ItemIcon aria-hidden="true" className={cn(value === 'full' && 'text-warning')} />
              <span className="truncate">{permissions[value].label}</span>
              {value === mode && <CheckIcon aria-hidden="true" className="ml-auto" />}
            </DropdownMenuItem>
          );
        })}
        {sessionId && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => defer(() => setGrantsOpen(true))}>
              <KeyIcon aria-hidden="true" />
              <span className="truncate">授权记录</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
      {sessionId && (
        <PermissionGrantsDialog
          open={grantsOpen}
          onOpenChange={setGrantsOpen}
          sessionId={sessionId}
        />
      )}
    </DropdownMenu>
  );
}
