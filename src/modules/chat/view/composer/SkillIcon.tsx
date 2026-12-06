import {
  ClipboardDocumentCheckIcon,
  DocumentMagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import type { OutlineIcon } from '../../../../ui/outline-icon';
import type { SkillOption } from './skill-tokens';

const builtinSkillIcons: Record<string, OutlineIcon> = {
  todo: ClipboardDocumentCheckIcon,
  'document-reading': DocumentMagnifyingGlassIcon,
};

export function builtinSkillIcon({ name, origin }: SkillOption, className: string) {
  const Icon = origin === 'builtin' ? builtinSkillIcons[name] : undefined;
  return Icon ? <Icon className={className} /> : null;
}

const skillMarkClass =
  'grid shrink-0 place-items-center border border-line bg-linear-to-br from-ink-2 to-ink text-ui-caption text-canvas dark:from-ink dark:to-ink-2';
export const skillTokenMarkClass = `${skillMarkClass} size-4.5 rounded-inline-control`;

export function SkillIcon({ skill }: { skill: SkillOption }) {
  return (
    <span aria-hidden="true" className={`${skillMarkClass} size-badge rounded-full`}>
      {builtinSkillIcon(skill, 'size-3.5 text-canvas') ?? skill.name.charAt(0).toUpperCase()}
    </span>
  );
}
