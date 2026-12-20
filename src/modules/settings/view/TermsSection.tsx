import { t as i18nT } from '../../../core/protocol/i18n';
import terms from '../../../../docs/terms.md?raw';
import { LegalDocument } from './LegalDoc';

export function TermsSection() {
  return (
    <LegalDocument markdown={terms} settingId="terms" title={i18nT('settings.terms_of_use')} />
  );
}
