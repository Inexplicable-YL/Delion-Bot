import blackLogo from '../../../../assets/Nisyro_black_bg.svg';
import whiteLogo from '../../../../assets/Nisyro_white_bg.svg';
import { cn } from '../../../ui/cn';

export function NisyroBrand({ alt = 'Nisyro', className }: { alt?: string; className?: string }) {
  return (
    <span className={cn('inline-grid', className)}>
      <img
        alt={alt}
        className="nisyro-brand-light col-start-1 row-start-1 h-full w-auto"
        src={whiteLogo}
      />
      <img
        alt=""
        aria-hidden="true"
        className="nisyro-brand-dark col-start-1 row-start-1 h-full w-auto"
        src={blackLogo}
      />
    </span>
  );
}
