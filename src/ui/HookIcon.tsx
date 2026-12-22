import { forwardRef, type SVGProps } from 'react';

export const HookIcon = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>(
  function HookIcon(props, ref) {
    return (
      <svg
        ref={ref}
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.5}
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <circle cx={17.25} cy={4.5} r={2.25} />
        <path d="M17.25 6.75V15a6 6 0 0 1-12 0v-4.5L9 14.25" />
      </svg>
    );
  },
);
