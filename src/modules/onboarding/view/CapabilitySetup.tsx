import { t as i18nT } from '../../../core/protocol/i18n';
import { StepButton } from './StepControls';
import { DocumentCapabilitiesSetup } from '../../document/view';

export function CapabilitySetup({ onDone }: { onDone: () => void }) {
  return (
    <div className="grid gap-7">
      <header className="grid gap-2">
        <h2 className="text-ui-large-title">{i18nT('onboarding.capability_development')}</h2>
        <p className="text-ui-body text-ink-2">
          {i18nT('onboarding.install_the_document_component')}
        </p>
      </header>
      <DocumentCapabilitiesSetup showInstalled />
      <StepButton
        idleLabel={i18nT('onboarding.complete_configuration')}
        state="idle"
        type="button"
        onClick={onDone}
      />
    </div>
  );
}
