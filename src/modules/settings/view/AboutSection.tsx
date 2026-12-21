import { t as i18nT } from '../../../core/protocol/i18n';
import {
  GlobeAltIcon as Globe,
  PencilIcon as Feather,
  CodeBracketIcon,
  ChatBubbleLeftRightIcon,
  VideoCameraIcon,
} from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import { Button } from '../../../ui/Button';
import { NisyroBrand } from './NisyroBrand';
import {
  creditSections,
  type CreditPerson,
  type CreditSection,
  type SocialLink,
  type SocialLinkKind,
} from './credits';
import { SectionHeader } from '../../../ui/SectionHeader';

const socialLinkMeta: Record<SocialLinkKind, { icon: ReactNode; label: string }> = {
  bilibili: { icon: <VideoCameraIcon />, label: 'settings.bilibili' },
  blog: { icon: <Feather />, label: 'settings.personal_blog' },
  github: { icon: <CodeBracketIcon />, label: 'settings.github_home_page' },
  zhihu: { icon: <ChatBubbleLeftRightIcon />, label: 'settings.zhihu' },
  website: { icon: <Globe />, label: 'settings.official_website' },
};

function PersonLinks({ links }: { links: SocialLink[] }) {
  return (
    <>
      {links.map(({ kind, label, url }) => {
        const meta = socialLinkMeta[kind];
        return (
          <Button
            asChild
            aria-label={i18nT(label ?? meta.label)}
            key={url}
            size="icon-sm"
            variant="ghost"
          >
            <a href={url} title={i18nT(label ?? meta.label)} rel="noreferrer" target="_blank">
              {meta.icon}
            </a>
          </Button>
        );
      })}
    </>
  );
}

function PersonIdentity({ person }: { person: CreditPerson }) {
  return (
    <div className="flex items-center gap-2.5">
      {person.logo ? (
        <span aria-hidden="true" className="inline-grid size-6">
          <img
            alt=""
            className="nisyro-brand-light col-start-1 row-start-1 size-full object-contain"
            src={person.logo.light}
          />
          <img
            alt=""
            className="nisyro-brand-dark col-start-1 row-start-1 size-full object-contain"
            src={person.logo.dark}
          />
        </span>
      ) : (
        <img
          alt=""
          aria-hidden="true"
          className="size-6 rounded-full object-cover"
          src={person.avatar}
        />
      )}
      <span className="text-ui-body text-ink">{i18nT(person.name)}</span>
    </div>
  );
}

function CreditSectionBlock({ section }: { section: CreditSection }) {
  return (
    <section className="grid gap-2">
      <h2 className="text-ui-title-3">{section.title}</h2>
      {section.people.map((person) => (
        <div className="flex items-center justify-between gap-3 py-1" key={person.name}>
          <PersonIdentity person={person} />
          {person.links ? (
            <div className="flex items-center gap-1.5">
              <PersonLinks links={person.links} />
            </div>
          ) : null}
        </div>
      ))}
    </section>
  );
}

export function AboutSection() {
  return (
    <div className="grid gap-10" data-setting-id="about">
      <SectionHeader title={i18nT('settings.about')} />
      <section className="grid justify-items-center gap-1.5 px-6 pb-10 pt-6 text-center">
        <NisyroBrand className="h-48 w-48" />
        <h2 className="text-ui-title-3">Nisyro</h2>
        <p className="text-ui-body text-ink-2">The world keeps changing. Nisyro stays with you.</p>
        <p className="mt-5 text-ui-subhead text-ink-2">
          {i18nT('settings.version')}
          {window.nisyro?.version ?? i18nT('settings.browser_preview')}
        </p>
        <Button asChild size="sm" variant="ghost">
          <a href="https://github.com/Inexplicable-YL/nisyro" rel="noreferrer" target="_blank">
            <CodeBracketIcon />
            {i18nT('settings.github_repository')}
          </a>
        </Button>
      </section>
      {creditSections.map((section) => (
        <CreditSectionBlock key={section.title} section={section} />
      ))}
    </div>
  );
}
