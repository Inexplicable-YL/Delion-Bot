import { useState } from 'react';
import type { ViewDefinition } from '../../../app/module';
import { LlmStep } from './steps/LlmStep';
import { WizardShell } from './WizardShell';
import { CapabilitySetup } from './CapabilitySetup';
import { onboardingClient } from './client';

type OnboardingFlowProps = {
  views: ViewDefinition[];
  onWizardDone: () => void;
};

export function OnboardingFlow({ views, onWizardDone }: OnboardingFlowProps) {
  const wizardSteps = [...views.flatMap((view) => view.onboarding ?? []), LlmStep, CapabilitySetup];
  const [step, setStep] = useState(0);

  const advance = () => setStep(step + 1);
  const back = () => {
    if (step > 0) setStep(step - 1);
  };
  const finish = () => {
    void onboardingClient.complete().catch(() => {});
    onWizardDone();
  };
  const CurrentStep = wizardSteps[step];
  const lastStep = step === wizardSteps.length - 1;
  return (
    <WizardShell
      onBack={step > 0 ? back : undefined}
      onSkip={lastStep ? undefined : advance}
      step={step}
      stepCount={wizardSteps.length}
    >
      {CurrentStep && <CurrentStep onDone={lastStep ? finish : advance} />}
    </WizardShell>
  );
}
