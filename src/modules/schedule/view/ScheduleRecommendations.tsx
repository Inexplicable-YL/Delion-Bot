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
    title: '每日简报',
    when: '工作日 09:00',
    description: '整理工作区动态和待跟进事项，列出当天的优先任务。',
    icon: DocumentTextIcon,
  },
  {
    title: '每周回顾',
    when: '周五 16:00',
    description: '回顾本周完成的工作，记录遗留事项和下周计划。',
    icon: CalendarDaysIcon,
  },
  {
    title: 'Issue 分类',
    when: '工作日 10:00',
    description: '归类新建的 issue，标出重复项与需要回复的问题。',
    icon: QueueListIcon,
  },
  {
    title: '技能复查',
    when: '周一 10:00',
    description: '检查常用技能的依赖和配置，汇总需要更新的地方。',
    icon: PuzzlePieceIcon,
  },
  {
    title: '主题与论文追踪',
    when: '每天 09:00',
    description: '追踪指定主题的新消息和论文，附来源与要点。',
    icon: AcademicCapIcon,
  },
  {
    title: '分支整理',
    when: '周五 17:00',
    description: '列出已合并或关闭的 PR 对应的本地分支，供复核。',
    icon: CodeBracketIcon,
  },
  {
    title: '天气与出行',
    when: '每天 07:30',
    description: '查看所在城市的天气，提醒带伞、加衣或调整出行。',
    icon: CloudIcon,
  },
  {
    title: '一周运动计划',
    when: '周日 20:00',
    description: '按训练目标和可用时间安排下一周的运动。',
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
    <section className="grid min-w-0 gap-3" aria-label="推荐任务">
      <h2 className="text-ui-title-3">推荐任务</h2>
      <div className="grid min-w-0 gap-2 @2xl:grid-cols-2">
        {recommendations.map(({ title, when, description, icon: Icon }) => (
          <Card asChild key={title} className="in-data-wallpaper:bg-(--wallpaper-panel)">
            <button
              type="button"
              disabled={disabled}
              className="flex min-w-0 items-start gap-3 p-card-ui text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink disabled:opacity-50"
              onClick={() =>
                onChoose(
                  `请创建「${title}」自动化任务，${when}运行。\n${description}\n保存前，请向我确认缺少的工作区、地点或偏好。`,
                )
              }
            >
              <Icon className="mt-0.5 size-5 shrink-0 text-ink-2" aria-hidden />
              <span className="grid min-w-0 gap-1">
                <span className="text-ui-headline">{title}</span>
                <span className="text-ui-callout text-ink-2">{description}</span>
                <span className="text-ui-caption text-ink-2 tabular-nums">{when}</span>
              </span>
            </button>
          </Card>
        ))}
      </div>
    </section>
  );
}
