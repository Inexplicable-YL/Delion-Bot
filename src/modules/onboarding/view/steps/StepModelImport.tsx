import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import { Checkbox } from '../../../../ui/Checkbox';
import { Input } from '../../../../ui/Input';
import { LLM_MODEL_LIMIT } from '../../../../core/protocol/llm-models';
import { capModels, selectedModels } from './model-import';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../../../ui/Dialog';

export function StepModelImportDialog({
  open,
  onOpenChange,
  options,
  preselected,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: string[];
  preselected: string[];
  onConfirm: (picked: string[]) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-dialog">
        <DialogTitle>{i18nT('onboarding.import_model')}</DialogTitle>
        <DialogDescription>
          {i18nT('onboarding.check_the_model_to')} {LLM_MODEL_LIMIT} {i18nT('onboarding.text')}
        </DialogDescription>
        <Picker
          onCancel={() => onOpenChange(false)}
          onConfirm={onConfirm}
          options={options}
          preselected={preselected}
        />
      </DialogContent>
    </Dialog>
  );
}

function Picker({
  options,
  preselected,
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  options: string[];
  preselected: string[];
  onConfirm: (picked: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState(() => new Set(preselected));
  const picked = selectedModels(options, checked);
  const dropped = picked.length - capModels(picked).models.length;
  const keyword = query.trim().toLowerCase();
  const visible = options.filter((id) => id.toLowerCase().includes(keyword));

  const toggle = (id: string) =>
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="mt-4 grid gap-3">
      <Input
        aria-label={i18nT('onboarding.search_model_id')}
        autoFocus
        onChange={(event) => setQuery(event.target.value)}
        placeholder={i18nT('onboarding.searching_for_models', {
          value0: options.length,
        })}
        value={query}
      />
      <Card className="max-h-64 overflow-y-auto">
        {visible.length === 0 ? (
          <p className="px-3 py-4 text-ui-subhead text-ink-2">
            {i18nT('onboarding.no_matching_model')}
          </p>
        ) : (
          visible.map((id) => (
            <label
              className="flex min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 transition-colors hover:bg-hover"
              key={id}
            >
              <Checkbox checked={checked.has(id)} onChange={() => toggle(id)} />
              <span className="min-w-0 flex-1 truncate font-mono text-ui-subhead" title={id}>
                {id}
              </span>
            </label>
          ))
        )}
      </Card>
      <p className="text-ui-subhead text-ink-2" role="status">
        {i18nT('onboarding.selected')}
        {picked.length} {i18nT('onboarding.a')}
        {dropped > 0
          ? i18nT('onboarding.excess_will_not_be', {
              value0: dropped,
            })
          : ''}
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button onClick={onCancel} size="sm" variant="secondary">
          {i18nT('onboarding.cancel')}
        </Button>
        <Button disabled={picked.length === 0} onClick={() => onConfirm(picked)} size="sm">
          {i18nT('onboarding.import_selected')}
          {picked.length}
          {i18nT('onboarding.a')}
        </Button>
      </div>
    </div>
  );
}
