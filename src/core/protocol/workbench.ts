import { t as i18nT } from './i18n';
import { z } from 'zod';

const tabKinds = ['chat', 'document', 'review', 'terminal'] as const;
export type TabKind = (typeof tabKinds)[number];
export type TabId = `${TabKind}:${string}`;

export type SplitOrientation = 'vertical' | 'horizontal';

export interface GroupNode {
  type: 'group';
  id: string;
  tabs: TabId[];
  active: TabId | null;
  preview?: TabId;
  pinned?: TabId[];
}

export interface SplitNode {
  type: 'split';
  orientation: SplitOrientation;
  ratio: number;
  children: LayoutNode[];
}

export type LayoutNode = GroupNode | SplitNode;

export interface WorkbenchLayout {
  root: LayoutNode;
  focus: string;
  maximized: string | null;
}

export const workbenchOwnerSchema = z.object({
  kind: z.enum(['project', 'session']),
  id: z.uuid(),
});
export type WorkbenchOwner = z.infer<typeof workbenchOwnerSchema>;

export function sameOwner(a: WorkbenchOwner | null, b: WorkbenchOwner | null): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}

export const ratioMin = 0.05;
export const ratioMax = 0.95;
export const maxLayoutNodes = 31;
export const maxTabsPerGroup = 30;
const maxSplitChildren = 4;

export const tabIdSchema = z
  .templateLiteral([z.enum(tabKinds), z.literal(':'), z.string().min(1)])
  .refine((value) => value.length <= 512, { message: 'core.tabid_is_too_long' });
const groupIdSchema = z.string().min(1).max(64);

const groupNodeSchema = z
  .object({
    type: z.literal('group'),
    id: groupIdSchema,
    tabs: z.array(tabIdSchema).max(maxTabsPerGroup),
    active: tabIdSchema.nullable(),
    pinned: z.array(tabIdSchema).max(maxTabsPerGroup).optional(),
    preview: tabIdSchema.optional(),
  })
  .refine((node) => new Set(node.tabs).size === node.tabs.length, {
    message: 'core.duplicate_tags_within_group',
    path: ['tabs'],
  })
  .refine((node) => node.active === null || node.tabs.includes(node.active), {
    message: 'core.activity_tag_is_not',
    path: ['active'],
  });

const splitNodeSchema: z.ZodType<SplitNode> = z.object({
  type: z.literal('split'),
  orientation: z.enum(['vertical', 'horizontal']),
  ratio: z.number().min(ratioMin).max(ratioMax),
  children: z
    .array(z.lazy(() => layoutNodeSchema))
    .min(2)
    .max(maxSplitChildren),
});

const layoutNodeSchema: z.ZodType<LayoutNode> = z.union([groupNodeSchema, splitNodeSchema]);

export const workbenchLayoutSchema: z.ZodType<WorkbenchLayout> = z
  .object({
    root: layoutNodeSchema,
    focus: groupIdSchema,
    maximized: groupIdSchema.nullable(),
  })
  .superRefine((layout, ctx) => {
    const count = (node: LayoutNode): number =>
      node.type === 'group' ? 1 : 1 + node.children.reduce((sum, child) => sum + count(child), 0);
    if (count(layout.root) > maxLayoutNodes)
      ctx.addIssue({
        code: 'custom',
        path: ['root'],
        message: i18nT('core.the_number_of_layout', {
          value0: maxLayoutNodes,
        }),
      });
    const groups = new Set<string>();
    const collect = (node: LayoutNode) => {
      if (node.type === 'group') groups.add(node.id);
      else node.children.forEach(collect);
    };
    collect(layout.root);
    if (!groups.has(layout.focus))
      ctx.addIssue({
        code: 'custom',
        path: ['focus'],
        message: i18nT('core.focus_group_does_not'),
      });
    if (layout.maximized !== null && !groups.has(layout.maximized))
      ctx.addIssue({
        code: 'custom',
        path: ['maximized'],
        message: i18nT('core.maximize_group_does_not'),
      });
  });
