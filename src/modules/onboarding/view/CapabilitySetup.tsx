import { StepButton } from './StepControls';
import { DocumentCapabilitiesSetup } from '../../document/view';

export function CapabilitySetup({ onDone }: { onDone: () => void }) {
  return (
    <div className="grid gap-7">
      <header className="grid gap-2">
        <h2 className="text-ui-large-title">能力拓展</h2>
        <p className="text-ui-body text-ink-2">
          按需安装文档组件，Agent 就能读取和编辑 Office 文档与 PDF。
        </p>
      </header>
      <DocumentCapabilitiesSetup showInstalled />
      <StepButton idleLabel="完成配置" state="idle" type="button" onClick={onDone} />
    </div>
  );
}
