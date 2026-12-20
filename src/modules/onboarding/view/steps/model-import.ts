import { t as i18nT } from '../../../../core/protocol/i18n';
import { LLM_MODEL_LIMIT } from '../../../../core/protocol/llm-models';

export function selectedModels(options: string[], checked: ReadonlySet<string>): string[] {
  return options.filter((id) => checked.has(id));
}

export function capModels(
  picked: string[],
  limit = LLM_MODEL_LIMIT,
): { models: string[]; notice: string } {
  if (picked.length <= limit)
    return {
      models: picked,
      notice: i18nT('onboarding.models_imported', { value0: picked.length }),
    };
  return {
    models: picked.slice(0, limit),
    notice: i18nT('onboarding.there_are_too_many', {
      value0: limit,
      value1: picked.length - limit,
    }),
  };
}
