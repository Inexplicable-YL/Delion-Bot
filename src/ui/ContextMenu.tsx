import { ContextMenu as ContextMenuPrimitive } from 'radix-ui';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import type * as React from 'react';
import { cn } from './cn';
import { menuItem, menuItemDestructive, menuPanel } from './menu-styles';

function ContextMenu({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuTrigger({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />;
}

function ContextMenuContent({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        align="start"
        className={cn(
          menuPanel,
          'max-h-(--radix-context-menu-content-available-height) max-w-(--radix-context-menu-content-available-width) origin-(--radix-context-menu-content-transform-origin)',
          className,
        )}
        data-slot="context-menu-content"
        side="bottom"
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuItem({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  variant?: 'default' | 'destructive';
}) {
  return (
    <ContextMenuPrimitive.Item
      className={cn(menuItem, menuItemDestructive, className)}
      data-slot="context-menu-item"
      data-variant={variant}
      {...props}
    />
  );
}

function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      className={cn('-mx-1 my-1 h-px bg-line', className)}
      data-slot="context-menu-separator"
      {...props}
    />
  );
}

export function ContextMenuSub({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <ContextMenuPrimitive.Sub>
      <ContextMenuPrimitive.SubTrigger className={cn(menuItem, 'data-[state=open]:bg-accent-tint')}>
        {label}
        <ChevronRightIcon aria-hidden className="ml-auto" />
      </ContextMenuPrimitive.SubTrigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.SubContent
          className={cn(
            menuPanel,
            'max-h-(--radix-context-menu-content-available-height) min-w-56 max-w-(--radix-context-menu-content-available-width) wrap-anywhere',
          )}
        >
          {children}
        </ContextMenuPrimitive.SubContent>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Sub>
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
};
