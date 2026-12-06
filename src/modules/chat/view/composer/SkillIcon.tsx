import {
  ClipboardDocumentCheckIcon,
  DocumentMagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import type { OutlineIcon } from '../../../../ui/outline-icon';
import { cn } from '../../../../ui/cn';
import type { SkillOption } from './skill-tokens';
import { documentSkillIcon } from '../../../document/view';

const builtinSkillIcons: Record<string, { icon: OutlineIcon; color: string }> = {
  todo: { icon: ClipboardDocumentCheckIcon, color: 'text-success' },
  'document-reading': { icon: DocumentMagnifyingGlassIcon, color: 'text-accent-ink' },
};

export function builtinSkillIcon({ name, origin }: SkillOption, className: string) {
  if (origin !== 'builtin') return null;
  const entry = builtinSkillIcons[name];
  if (!entry) return documentSkillIcon(name, className);
  const Icon = entry.icon;
  return <Icon className={cn(className, entry.color)} />;
}

export const skillIconSurfaceClass = 'bg-linear-to-br from-canvas via-page to-fill';

const skillMarkClass = `grid shrink-0 place-items-center border border-line text-ui-caption text-ink ${skillIconSurfaceClass}`;

export const skillTokenMarkClass = `${skillMarkClass} size-4 rounded-inline-control`;

export function SkillIcon({ skill }: { skill: SkillOption }) {
  return (
    <span aria-hidden="true" className={`${skillMarkClass} size-badge rounded-full`}>
      {builtinSkillIcon(skill, 'size-3.5') ?? skill.name.charAt(0).toUpperCase()}
    </span>
  );
}
