import {
  DocumentTextIcon,
  PresentationChartBarIcon,
  TableCellsIcon,
  DocumentIcon,
} from '@heroicons/react/24/outline';
import type { OutlineIcon } from '../../../ui/outline-icon';
import { cn } from '../../../ui/cn';

const icons: Record<string, { icon: OutlineIcon; color: string }> = {
  docx: { icon: DocumentTextIcon, color: 'text-accent-ink' },
  pptx: { icon: PresentationChartBarIcon, color: 'text-warning' },
  xlsx: { icon: TableCellsIcon, color: 'text-success' },
  pdf: { icon: DocumentIcon, color: 'text-danger' },
};

export function documentSkillIcon(name: string, className: string) {
  const entry = icons[name];
  if (!entry) return null;
  const Icon = entry.icon;
  return <Icon className={cn(className, entry.color)} />;
}
