import type { ReactNode } from 'react';
import { StepButton } from './StepControls';
import { DocumentCapabilitiesSetup } from '../../document/view';

export function CapabilitySetup({
  onDone,
  children,
}: {
  onDone: () => void;
  children: (content: ReactNode, footer: ReactNode) => ReactNode;
}) {
  const content = (
    <div className="grid gap-7">
      <h2 className="text-ui-large-title">能力拓展</h2>
      <DocumentCapabilitiesSetup />
    </div>
  );
  const footer = (
    <StepButton
      state="idle"
      idleLabel="完成配置"
      busyLabel="完成配置"
      successLabel="完成配置"
      type="button"
      onClick={onDone}
    />
  );
  return children(content, footer);
}
