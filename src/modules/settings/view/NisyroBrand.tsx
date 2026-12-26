import sidebarLogo from '../../../../assets/Nisyro-sidebar.png';
import { cn } from '../../../ui/cn';

export function NisyroBrand({ alt = 'Nisyro', className }: { alt?: string; className?: string }) {
  return (
    <img
      alt={alt}
      className={cn('-translate-y-sidebar-logo-offset object-contain', className)}
      src={sidebarLogo}
    />
  );
}
