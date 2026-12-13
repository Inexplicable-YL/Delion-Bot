import { useState, type ReactNode } from 'react';
import type { ViewDefinition } from '../../../app/module';
import { AboutSection } from './AboutSection';
import { AppearanceSection } from './AppearanceSection';
import { CapabilitiesSection } from './agent/CapabilitiesSection';
import { CommandsSection } from './agent/CommandsSection';
import { GeneralSection } from './GeneralSection';
import { LlmSection } from './agent/LlmSection';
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
  const [target, setTarget] = useState<{ section: SettingsSectionId; keyword: string }>();
  const locate = (node: HTMLDivElement | null) => {
    if (!node || !target?.keyword || target.section !== section) return;
    const find = () => {
      const heading = Array.from(node.querySelectorAll('h2,h3')).find((item) =>
        item.textContent?.toLowerCase().includes(target.keyword),
      );
      if (!heading) return false;
      heading.scrollIntoView({ block: 'center' });
      return true;
    };
    if (find()) return;
    const observer = new MutationObserver(() => {
      if (find()) observer.disconnect();
    });
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-app-gap bg-page md:flex-row">
      <SettingsNav
        onSectionChange={(section, query) => {
          setTarget({ section, keyword: query.trim().toLowerCase() });
          onSectionChange(section);
        }}
        value={section}
      />
      <div className="relative isolate flex min-h-0 min-w-0 flex-1">
        {(section === 'privacy' || section === 'terms') && (
          <div
            aria-hidden="true"
            data-legal-pane=""
            className="pointer-events-none absolute inset-0 -z-10"
          />
        )}
        <div
          ref={locate}
          key={section}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:none]"
        >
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
            {section === 'storage' && <StorageSection views={views} />}
            {shellSections[section]}
            {section === 'providers' && <LlmSection />}
            {section === 'capabilities' && <CapabilitiesSection />}
            {section === 'commands' && <CommandsSection />}
            {section === 'skills' && <SkillsSection />}
            {section === 'about' && <AboutSection />}
            {section === 'privacy' && <PrivacySection />}
            {section === 'terms' && <TermsSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
