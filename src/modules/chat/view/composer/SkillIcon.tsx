import { BookOpenIcon, ClipboardDocumentCheckIcon } from '@heroicons/react/24/outline';
import type { OutlineIcon } from '../../../../ui/outline-icon';
import type { SkillOption } from './skill-tokens';
import { documentSkillIcon } from '../../../document/view';

const builtinSkillIcons: Record<string, OutlineIcon> = {
  todo: ClipboardDocumentCheckIcon,
  'document-reading': BookOpenIcon,
};

export function builtinSkillIcon({ name, origin }: SkillOption, className: string) {
  if (origin !== 'builtin') return null;
  const Icon = builtinSkillIcons[name];
  if (!Icon) return documentSkillIcon(name, className);
  return <Icon className={`${className} text-page`} />;
}

export const skillIconSurfaceClass = 'bg-ink text-page';

const skillMarkClass = `grid shrink-0 place-items-center text-ui-caption ${skillIconSurfaceClass}`;

export function SkillIcon({ skill, size = 'sm' }: { skill: SkillOption; size?: 'xs' | 'sm' }) {
  return (
    <span
      aria-hidden="true"
      className={`${skillMarkClass} ${size === 'xs' ? 'size-4' : 'size-badge'} rounded-full font-normal`}
    >
      {builtinSkillIcon(skill, size === 'xs' ? 'size-3' : 'size-3.5') ??
        skill.name.charAt(0).toUpperCase()}
    </span>
  );
}
