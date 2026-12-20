import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import {
  ArrowLeftIcon as ArrowLeft,
  ArrowRightIcon as ArrowRight,
} from '@heroicons/react/24/outline';
import { cn } from '../../../ui/cn';
import { OnboardingWindowBar } from './OnboardingWindowBar';
import { Button } from '../../../ui/Button';

type WizardShellProps = {
  step: number;
  stepCount: number;
  onBack?: () => void;
  onSkip?: () => void;
  footer?: ReactNode;
  children: ReactNode;
};

export function WizardShell({
  step,
  stepCount,
  onBack,
  onSkip,
  footer,
  children,
}: WizardShellProps) {
  const [motionStep, setMotionStep] = useState({ step, direction: 0 });
  if (motionStep.step !== step) {
    setMotionStep({ step, direction: step > motionStep.step ? 1 : -1 });
  }
  const { direction } = motionStep;

  return (
    <div className="grid h-dvh grid-rows-[auto_1fr_auto] bg-page text-ink" data-density="product">
      <OnboardingWindowBar>
        {stepCount > 0 && (
          <div
            aria-label={i18nT('onboarding.step_of', {
              value0: step + 1,
              value1: stepCount,
            })}
            className="flex items-center gap-2"
            role="group"
          >
            {Array.from({ length: stepCount }, (_, index) => (
              <span
                aria-current={index === step ? 'step' : undefined}
                className={cn(
                  'h-1.5 rounded-full ',
                  index === step ? 'w-5 bg-accent' : 'w-1.5 bg-line-strong',
                )}
                key={index}
              />
            ))}
          </div>
        )}
      </OnboardingWindowBar>
      <div className="grid min-h-0 content-start justify-items-center overflow-y-auto p-6 [@media(max-height:560px)]:p-4">
        <div
          className={cn(
            'w-full max-w-reading rounded-card bg-surface p-card-ui shadow-card motion-reduce:animate-none',
            direction > 0 && 'animate-step-in-next',
            direction < 0 && 'animate-step-in-prev',
          )}
          key={step}
        >
          {children}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-app-gap px-app pb-app">
        <div className="justify-self-start">
          {onBack && (
            <Button className="text-ink-2" onClick={onBack} variant="ghost">
              <ArrowLeft aria-hidden="true" />
              {i18nT('onboarding.previous_step')}
            </Button>
          )}
        </div>
        {footer ?? (
          <p className="text-center text-ui-subhead text-ink-2">
            {i18nT('onboarding.all_data_is_stored')}
          </p>
        )}
        {onSkip ? (
          <Button className="justify-self-end text-ink-2" onClick={onSkip} variant="ghost">
            {i18nT('onboarding.skip')}

            <ArrowRight aria-hidden="true" />
          </Button>
        ) : (
          <div />
        )}
      </div>
    </div>
  );
}
