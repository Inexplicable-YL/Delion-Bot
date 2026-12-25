import { useState, type ReactNode, type RefCallback } from 'react';
import type { ViewDefinition } from '../../../app/module';
import { AboutSection } from './AboutSection';
import { AppearanceSection } from './AppearanceSection';
import { CapabilitiesSection } from './agent/CapabilitiesSection';
import { CodeReviewSection } from './CodeReviewSection';
import { CommandsSection } from './agent/CommandsSection';
import { DiagnosticsSection } from './DiagnosticsSection';
import { FeaturesSection } from './FeaturesSection';
import { GeneralSection } from './GeneralSection';
import { LlmSection } from './agent/LlmSection';
import { PrivacySection } from './PrivacySection';
import { HooksSection } from './agent/HooksSection';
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
  fontSize: number;
  onFontSizeChange: (size: number) => Promise<void>;
  onThemeChange: (theme: ThemePreference) => Promise<void>;
  onZoomChange: (zoom: ZoomPreference) => Promise<void>;
  theme: ThemePreference;
  zoom: ZoomPreference;
};

function locateSetting(node: HTMLDivElement, id: string) {
  let highlighted: Element | undefined;
  const find = () => {
    let row = node.querySelector(`[data-setting-id="${id}"]`);
    if (!row && (id === 'retryDelay' || id === 'retryAfterLimit'))
      row = node.querySelector('[data-setting-id="retries"]');
    if (!row && id === 'capability-subagent-limit')
      row = node.querySelector('[data-setting-id="capability-task"]:has([aria-checked="false"])');
    if (!row) return false;
    const details = row.closest('details');
    if (details) details.open = true;
    highlighted = row.matches('section, details') ? row.firstElementChild! : row;
    highlighted.scrollIntoView({ block: 'center' });
    highlighted.setAttribute('data-setting-highlight', '');
    return true;
  };
  const observer = new MutationObserver(() => {
    if (find()) observer.disconnect();
  });
  if (!find()) observer.observe(node, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    highlighted?.removeAttribute('data-setting-highlight');
  };
}

export function SettingsView({
  section,
  onSectionChange,
  views,
  shellSections,
  fontSize,
  onFontSizeChange,
  onThemeChange,
  onZoomChange,
  theme,
  zoom,
}: SettingsViewProps) {
  const [target, setTarget] = useState<{
    section: SettingsSectionId;
    id: string;
    locate: RefCallback<HTMLDivElement>;
  }>();
  const selected = target?.section === section ? target : undefined;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-app-gap bg-page md:flex-row">
      <SettingsNav
        selectedSetting={selected?.id}
        onSectionChange={(section, id) => {
          setTarget(
            id
              ? { section, id, locate: (node) => (node ? locateSetting(node, id) : undefined) }
              : undefined,
          );
          onSectionChange(section);
        }}
        value={section}
      />
      <div className="relative isolate flex min-h-0 min-w-0 flex-1 rounded-panel bg-surface in-data-wallpaper:bg-transparent">
        {(section === 'privacy' || section === 'terms') && (
          <div
            aria-hidden="true"
            data-legal-pane=""
            className="pointer-events-none absolute inset-0 -z-10"
          />
        )}
        <div
          ref={selected?.locate}
          key={section}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:none]"
        >
          <div data-settings="" className="mx-auto w-full max-w-3xl px-app pb-10 pt-8 md:pt-10">
            {section === 'general' && <GeneralSection />}
            {section === 'features' && <FeaturesSection />}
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
            {section === 'diagnostics' && <DiagnosticsSection />}
            {shellSections[section]}
            {section === 'providers' && <LlmSection />}
            {section === 'capabilities' && <CapabilitiesSection />}
            {section === 'commands' && <CommandsSection />}
            {section === 'skills' && <SkillsSection />}
            {section === 'hooks' && <HooksSection />}
            {section === 'review' && <CodeReviewSection />}
            {section === 'about' && <AboutSection />}
            {section === 'privacy' && <PrivacySection />}
            {section === 'terms' && <TermsSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
