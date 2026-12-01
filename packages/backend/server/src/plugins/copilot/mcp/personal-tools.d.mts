import type { WorkspaceMcpToolDefinition } from './provider';

export function personalTools(options: {
  baseUrl: string;
  publicUrl: string;
  syncOrigin?: string;
  version: string;
  writable: boolean;
  withSession<T>(run: (cookie: string) => Promise<T>): Promise<T>;
  listWorkspaces(includeProfile: boolean): Promise<unknown>;
  readableDocuments(
    workspaceId: string,
    protocol: 1 | 2
  ): Promise<
    {
      id: string;
      title: string | null;
      updatedDate: number;
      inTrash?: boolean;
    }[]
  >;
  syncProtocol(): Promise<1 | 2>;
  authorize(
    name: string,
    workspaceId: string,
    args: Record<string, unknown>,
    readOnly: boolean
  ): Promise<void>;
}): WorkspaceMcpToolDefinition[];
