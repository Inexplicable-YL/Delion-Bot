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
import { PromptInputOption, PromptInputTrigger } from '../../../../ui/agent/PromptInput';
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

export const permissions = {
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
  inline = false,
  mode,
  sessionId,
  onSelect,
  side,
}: {
  inline?: boolean;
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
  const options = permissionModeSchema.options.map((value) => {
    const { icon: ItemIcon, detail, label } = permissions[value];
    const selected = value === mode;
    const tone = value === 'full' && 'text-warning';
    const children = (
      <>
        <ItemIcon aria-hidden="true" className={cn(inline && 'size-4 shrink-0', tone)} />
        <span className="truncate">{label}</span>
        {selected && (
          <CheckIcon aria-hidden="true" className={cn('ml-auto', inline && 'size-4 shrink-0')} />
        )}
      </>
    );
    return inline ? (
      <PromptInputOption
        key={value}
        active={selected}
        aria-pressed={selected}
        autoFocus={selected}
        className={cn('gap-2', tone)}
        onClick={() => onSelect(value)}
        title={detail}
      >
        {children}
      </PromptInputOption>
    ) : (
      <DropdownMenuItem
        key={value}
        aria-checked={selected}
        className={cn('focus:bg-hover data-[highlighted]:bg-hover', tone)}
        onSelect={() => defer(() => onSelect(value))}
        role="menuitemradio"
        title={detail}
      >
        {children}
      </DropdownMenuItem>
    );
  });
  return (
    <>
      {inline ? (
        <>
          {options}
          {sessionId && (
            <PromptInputOption active={false} className="gap-2" onClick={() => setGrantsOpen(true)}>
              <KeyIcon aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate">授权记录</span>
            </PromptInputOption>
          )}
        </>
      ) : (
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
              className={cn(
                'text-ui-callout',
                mode === 'full' && 'text-warning hover:text-warning',
              )}
              data-slot="composer-permission"
              title={permissions[mode].label}
            >
              <ModeIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{permissions[mode].label}</span>
              <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
            </PromptInputTrigger>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align={align}
            className="w-permission-options"
            onCloseAutoFocus={onCloseAutoFocus}
            side={side}
          >
            {options}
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
        </DropdownMenu>
      )}
      {sessionId && (
        <PermissionGrantsDialog
          open={grantsOpen}
          onOpenChange={setGrantsOpen}
          sessionId={sessionId}
        />
      )}
    </>
  );
}
