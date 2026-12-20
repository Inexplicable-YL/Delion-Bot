import { t as i18nT } from '../../../core/protocol/i18n';
import {
  AcademicCapIcon,
  CalendarDaysIcon,
  ClipboardDocumentListIcon,
  CloudIcon,
  CodeBracketIcon,
  DocumentTextIcon,
  PuzzlePieceIcon,
  QueueListIcon,
} from '@heroicons/react/24/outline';
import { Card } from '../../../ui/Card';

const recommendations = [
  {
    title: 'schedule.daily_briefing',
    when: 'schedule.weekdays_09_00',
    description: 'schedule.organize_workspace_updates_and',
    icon: DocumentTextIcon,
  },
  {
    title: 'schedule.weekly_review',
    when: 'schedule.friday_16_00',
    description: 'schedule.review_the_work_completed',
    icon: CalendarDaysIcon,
  },
  {
    title: 'schedule.issue_classification',
    when: 'schedule.weekdays_10_00',
    description: 'schedule.categorize_newly_created_issues',
    icon: QueueListIcon,
  },
  {
    title: 'schedule.skill_review',
    when: 'schedule.monday_10_00',
    description: 'schedule.check_the_dependencies_and',
    icon: PuzzlePieceIcon,
  },
  {
    title: 'schedule.topic_and_paper_tracking',
    when: 'schedule.everyday_09_00',
    description: 'schedule.track_new_news_and',
    icon: AcademicCapIcon,
  },
  {
    title: 'schedule.branch_organization',
    when: 'schedule.friday_17_00',
    description: 'schedule.list_local_branches_corresponding',
    icon: CodeBracketIcon,
  },
  {
    title: 'schedule.weather_and_travel',
    when: 'schedule.everyday_07_30',
    description: 'schedule.check_the_weather_in',
    icon: CloudIcon,
  },
  {
    title: 'schedule.one_week_exercise_plan',
    when: 'schedule.sunday_20_00',
    description: 'schedule.plan_your_next_week',
    icon: ClipboardDocumentListIcon,
  },
];

export function ScheduleRecommendations({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (prompt: string) => void;
}) {
  return (
    <section className="grid min-w-0 gap-3" aria-label={i18nT('schedule.recommended_tasks')}>
      <h2 className="text-ui-title-3">{i18nT('schedule.recommended_tasks')}</h2>
      <div className="grid min-w-0 gap-2 @2xl:grid-cols-2">
        {recommendations.map(({ title, when, description, icon: Icon }) => (
          <Card asChild key={title} className="in-data-wallpaper:wallpaper-panel">
            <button
              type="button"
              disabled={disabled}
              className="flex min-w-0 items-start gap-3 p-card-ui text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink disabled:opacity-50"
              onClick={() =>
                onChoose(
                  i18nT('schedule.please_create_automation_task', {
                    value0: i18nT(title),
                    value1: i18nT(when),
                    value2: i18nT(description),
                  }),
                )
              }
            >
              <Icon className="mt-0.5 size-5 shrink-0 text-ink-2" aria-hidden />
              <span className="grid min-w-0 gap-1">
                <span className="text-ui-headline">{i18nT(title)}</span>
                <span className="text-ui-callout text-ink-2">{i18nT(description)}</span>
                <span className="text-ui-caption text-ink-2 tabular-nums">{i18nT(when)}</span>
              </span>
            </button>
          </Card>
        ))}
      </div>
    </section>
  );
}
