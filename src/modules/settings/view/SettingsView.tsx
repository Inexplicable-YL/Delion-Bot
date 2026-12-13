import type { ReactNode } from 'react';
import type { ViewDefinition } from '../../../app/module';
import { AboutSection } from './AboutSection';
import { AppearanceSection } from './AppearanceSection';
import { CapabilitiesSection } from './agent/CapabilitiesSection';
import { CommandsSection } from './agent/CommandsSection';
import { ConversationSection } from './agent/ConversationSection';
import { StatusLineSection } from './agent/StatusLineSection';
import { GeneralSection } from './GeneralSection';
import { LlmSection } from './agent/LlmSection';
import { NotificationsSection } from './NotificationsSection';
import { PrivacySection } from './PrivacySection';
import { SkillsSection } from './agent/SkillsSection';
import { StorageSection } from './StorageSection';
import { TermsSection } from './TermsSection';
import { SettingsNav, type SettingsSectionId } from './SettingsNav';
import type { ThemePreference, ZoomPreference } from '../contract';

type SettingsViewProps = {
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
  views: ViewDefinition[];
  shellSections: Partial<Record<SettingsSectionId, ReactNode>>;
  navEntries: ReactNode;
  fontSize: number;
  onFontSizeChange: (size: number) => Promise<void>;
  onThemeChange: (theme: ThemePreference) => Promise<void>;
  onZoomChange: (zoom: ZoomPreference) => Promise<void>;
  theme: ThemePreference;
  zoom: ZoomPreference;
};

export function SettingsView({
  section,
  onSectionChange,
  views,
  shellSections,
  navEntries,
  fontSize,
  onFontSizeChange,
  onThemeChange,
  onZoomChange,
  theme,
  zoom,
}: SettingsViewProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-app-gap bg-page md:flex-row">
      <SettingsNav onSectionChange={onSectionChange} value={section} />
      <div key={section} className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:none]">
        <div className="mx-auto w-full max-w-reading px-app pb-8 pt-app">
          {section === 'general' && <GeneralSection navEntries={navEntries} />}
          {section === 'appearance' && (
            <AppearanceSection
              fontSize={fontSize}
              onFontSizeChange={onFontSizeChange}
              onThemeChange={onThemeChange}
              onZoomChange={onZoomChange}
              theme={theme}
              zoom={zoom}
            />
          )}
          {section === 'notifications' && <NotificationsSection />}
          {section === 'storage' && <StorageSection views={views} />}
          {shellSections[section]}
          {section === 'providers' && <LlmSection />}
          {section === 'conversation' && <ConversationSection />}
          {section === 'statusLine' && <StatusLineSection />}
          {section === 'capabilities' && <CapabilitiesSection />}
          {section === 'commands' && <CommandsSection />}
          {section === 'skills' && <SkillsSection />}
          {section === 'about' && <AboutSection />}
          {section === 'privacy' && <PrivacySection />}
          {section === 'terms' && <TermsSection />}
        </div>
      </div>
    </div>
  );
}
