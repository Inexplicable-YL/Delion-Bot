import { createContext, useContext, type ReactNode } from 'react';

export interface WorkspaceHost {
  saveEditedFiles(path: string): Promise<boolean>;
  relocatePaths(from: string, to: string): void;
}

const detached: WorkspaceHost = {
  saveEditedFiles: async () => true,
  relocatePaths: () => {},
};

const WorkspaceHostContext = createContext<WorkspaceHost>(detached);

export function WorkspaceHostProvider({
  host,
  children,
}: {
  host: WorkspaceHost;
  children: ReactNode;
}) {
  return <WorkspaceHostContext.Provider value={host}>{children}</WorkspaceHostContext.Provider>;
}

export function useWorkspaceHost(): WorkspaceHost {
  return useContext(WorkspaceHostContext);
}
