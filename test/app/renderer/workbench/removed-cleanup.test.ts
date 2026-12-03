// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';
import {
  createDefaultLayout,
  walkGroups,
} from '../../../../src/app/renderer/workbench/layout-schema';
import {
  saveWorkbenchLayout,
  useWorkbenchLayout,
} from '../../../../src/app/renderer/workbench/layout-store';
import { purgeRemovedEntries } from '../../../../src/app/renderer/workbench/removed-cleanup';

const tabs = () => walkGroups(useWorkbenchLayout.getState().root).flatMap((group) => group.tabs);

beforeEach(() => {
  useWorkbenchLayout.setState({ ...createDefaultLayout(), owner: null, ready: false });
  useNavigationStore.setState({
    view: 'settings',
    target: null,
    projectId: null,
    sessionId: null,
    backStack: [],
    forwardStack: [],
  });
});

afterEach(async () => {
  await saveWorkbenchLayout();
});

describe('清理已删除的资料', () => {
  it('保留会话和来源标签，只关闭已经不存在的文件标签', () => {
    useWorkbenchLayout.setState({
      root: {
        type: 'group',
        id: 'primary',
        tabs: ['chat:s1', 'document:source:mail-1', 'document:file-1', 'document:file-2'],
        active: 'chat:s1',
      },
    });

    purgeRemovedEntries(new Set(['file-1']));

    expect(tabs()).toEqual(['chat:s1', 'document:source:mail-1', 'document:file-1']);
  });
});
