import type { WorkspaceMcpToolDefinition } from './provider';

export function personalTools(options: {
  baseUrl: string;
  publicUrl: string;
  version: string;
  writable: boolean;
  withSession<T>(run: (cookie: string) => Promise<T>): Promise<T>;
  listWorkspaces(includeProfile: boolean): Promise<unknown>;
  readableDocuments(workspaceId: string): Promise<
    {
      id: string;
      title: string | null;
      updatedDate: number;
      inTrash: boolean;
    }[]
  >;
  syncProtocol(): Promise<1 | 2>;
  applyLifecycle(
    workspaceId: string,
    docId: string,
    lifecycle: 'trash' | 'restore' | 'delete'
  ): Promise<unknown>;
  authorize(
    name: string,
    workspaceId: string,
    args: Record<string, unknown>,
    readOnly: boolean
  ): Promise<void>;
}): WorkspaceMcpToolDefinition[];
