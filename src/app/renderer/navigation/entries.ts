import type { ComponentType } from 'react';
import { LibraryIcon } from '../../../ui/LibraryIcon';
import type { NavTargets } from '../../module';
import { navPages } from '../../views';

export type NavEntryId = 'sources' | keyof NavTargets;

export const navEntries: Array<{
  id: NavEntryId;
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
}> = [{ id: 'sources', label: 'shell.information', icon: LibraryIcon }, ...navPages];
