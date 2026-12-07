import {
  DocumentTextIcon,
  PresentationChartBarIcon,
  TableCellsIcon,
  DocumentIcon,
} from '@heroicons/react/24/outline';
import type { OutlineIcon } from '../../../ui/outline-icon';

const icons: Record<string, OutlineIcon> = {
  docx: DocumentTextIcon,
  pptx: PresentationChartBarIcon,
  xlsx: TableCellsIcon,
  pdf: DocumentIcon,
};

export function documentSkillIcon(name: string, className: string) {
  const Icon = icons[name];
  return Icon ? <Icon className={`${className} text-page stroke-2`} /> : null;
}
