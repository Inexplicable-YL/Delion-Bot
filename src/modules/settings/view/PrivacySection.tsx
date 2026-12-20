import { t as i18nT } from '../../../core/protocol/i18n';
import privacy from '../../../../docs/privacy.md?raw';
import { LegalDocument } from './LegalDoc';

export function PrivacySection() {
  return (
    <LegalDocument
      markdown={privacy}
      settingId="privacy"
      title={i18nT('settings.privacy_policy')}
    />
  );
}
