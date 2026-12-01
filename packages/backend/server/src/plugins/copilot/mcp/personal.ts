import type { Server } from 'node:http';

import { HttpAdapterHost } from '@nestjs/core';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { McpAccessMode, PrismaClient } from '@prisma/client';

import { Config, URLHelper } from '../../../base';
import {
  SESSION_COOKIE_NAME,
  USER_COOKIE_NAME,
} from '../../../core/auth/input';
import { BackendRuntimeProvider } from '../../../core/backend-runtime';
import {
  PermissionAccess,
  WorkspaceRole,
  type DocAction,
  type WorkspaceAction,
} from '../../../core/permission';
import {
  canonicalizeDocumentIdentity,
  isOrdinaryWorkspaceDoc,
} from '../../../native';
import { personalTools } from './personal-tools.mjs';
import type { WorkspaceMcpServer } from './provider';

const workspaceActions: Record<string, WorkspaceAction> = {
  list_docs: 'Workspace.Read',
  search_docs: 'Workspace.Read',
  find_doc_by_title: 'Workspace.Read',
  list_docs_by_tag: 'Workspace.Read',
  inspect_template_structure: 'Workspace.Read',
  create_custom_property: 'Workspace.Properties.Create',
  delete_custom_property: 'Workspace.Properties.Delete',
  get_workspace: 'Workspace.Read',
  update_workspace: 'Workspace.Settings.Update',
  delete_workspace: 'Workspace.Delete',
  list_members: 'Workspace.Users.Read',
  invite_members: 'Workspace.Users.Manage',
  set_member_role: 'Workspace.Administrators.Manage',
  upload_blob: 'Workspace.Blobs.Upload',
  get_blob: 'Workspace.Read',
  delete_blob: 'Workspace.Blobs.Manage',
  cleanup_blobs: 'Workspace.Blobs.Manage',
  create_doc: 'Workspace.CreateDoc',
  create_doc_from_markdown: 'Workspace.CreateDoc',
  create_semantic_page: 'Workspace.CreateDoc',
  instantiate_template_native: 'Workspace.CreateDoc',
};

const docActions: Record<string, DocAction> = {
  publish_doc: 'Doc.Publish',
  revoke_doc: 'Doc.Unpublish',
  delete_doc: 'Doc.Delete',
  trash_doc: 'Doc.Trash',
  restore_doc: 'Doc.Restore',
  list_comments: 'Doc.Comments.Read',
  create_comment: 'Doc.Comments.Create',
  set_doc_property: 'Doc.Properties.Update',
  clear_doc_property: 'Doc.Properties.Update',
  list_histories: 'Doc.History.Read',
};

@Injectable()
export class PersonalMcpProvider {
  constructor(
    private readonly ac: PermissionAccess,
    private readonly db: PrismaClient,
    private readonly adapter: HttpAdapterHost,
    private readonly runtime: BackendRuntimeProvider,
    private readonly urls: URLHelper,
    private readonly config: Config
  ) {}

  for(userId: string, mode: McpAccessMode): WorkspaceMcpServer {
    const server = this.adapter.httpAdapter.getHttpServer() as Server;
    const address = server.address();
    const listen =
      typeof address === 'object' && address
        ? address.address
        : this.config.server.listenAddr;
    const port =
      typeof address === 'object' && address
        ? address.port
        : this.config.server.port;
    const host =
      listen === '0.0.0.0'
        ? '127.0.0.1'
        : listen === '::'
          ? '[::1]'
          : listen.includes(':')
            ? `[${listen}]`
            : listen;
    return {
      name: 'AFFiNE Personal MCP',
      version: '3.16.0',
      tools: personalTools({
        baseUrl:
          `http://${host}:${port}${this.config.server.path || ''}`.replace(
            /\/$/,
            ''
          ),
        publicUrl: this.urls.baseUrl,
        version: env.version,
        writable: mode === McpAccessMode.READ_WRITE,
        withSession: run => this.withSession(userId, run),
        listWorkspaces: async includeProfile => {
          const memberships = await this.db.workspaceMember.findMany({
            where: { userId, state: 'active' },
            select: { workspace: { select: { id: true, name: true } } },
            orderBy: { workspaceId: 'asc' },
          });
          const entries = await Promise.all(
            memberships.map(async ({ workspace }) => {
              const { role, permissions } = await this.ac
                .user(userId)
                .workspace(workspace.id)
                .permissions();
              return {
                id: workspace.id,
                role: role === null ? null : WorkspaceRole[role],
                permissions,
                name: includeProfile ? workspace.name : null,
                url: `${this.urls.baseUrl}/workspace/${encodeURIComponent(workspace.id)}`,
              };
            })
          );
          return entries.filter(entry => entry.permissions['Workspace.Read']);
        },
        syncProtocol: async () =>
          (await this.runtime.getWorkspaceLifecycleActiveV1()) ? 2 : 1,
        applyLifecycle: (workspaceId, docId, lifecycle) =>
          this.runtime.executeDomainCommandV1({
            command: 'apply_doc_lifecycle',
            actorUserId: userId,
            workspaceId,
            docId,
            lifecycle,
          }),
        readableDocuments: async workspaceId => {
          const { docs } = await this.runtime.getWorkspaceStateV1(
            workspaceId,
            userId
          );
          const pages = await this.db.workspaceDoc.findMany({
            where: { workspaceId },
            select: { docId: true, title: true },
          });
          const titles = new Map(pages.map(page => [page.docId, page.title]));
          return docs.map(doc => ({
            id: doc.docId,
            title: titles.get(doc.docId) ?? null,
            updatedDate: doc.timestamp,
            inTrash: doc.lifecycle === 'trashed',
          }));
        },
        authorize: (name, workspaceId, args, readOnly) =>
          this.authorize(userId, name, workspaceId, args, readOnly),
      }),
    };
  }

  private async withSession<T>(
    userId: string,
    run: (cookie: string) => Promise<T>
  ): Promise<T> {
    // Upstream GraphQL and sync calls use the same ACLs as the web app.
    // Create a separate, expiring session for this invocation only.
    const session = await this.db.session.create({
      data: {
        userSessions: {
          create: {
            userId,
            signInClientVersion: env.version,
            expiresAt: new Date(Date.now() + 5 * 60_000),
          },
        },
      },
      select: { id: true },
    });
    try {
      return await run(
        `${SESSION_COOKIE_NAME}=${session.id}; ${USER_COOKIE_NAME}=${encodeURIComponent(userId)}`
      );
    } finally {
      await this.db.session.deleteMany({ where: { id: session.id } });
    }
  }

  private async authorize(
    userId: string,
    name: string,
    workspaceId: string,
    args: Record<string, unknown>,
    readOnly: boolean
  ) {
    const membership = await this.db.workspaceMember.findFirst({
      where: { workspaceId, userId, state: 'active' },
      select: { role: true },
    });
    if (!membership) throw new ForbiddenException();
    const workspace = this.ac.user(userId).workspace(workspaceId);
    await workspace.assert('Workspace.Read');
    if (name === 'set_member_role') {
      if (membership.role !== 'owner') throw new ForbiddenException();
      const target = await this.db.workspaceMember.findFirst({
        where: {
          workspaceId,
          userId: String(args.userId),
          state: 'active',
          role: { in: ['member', 'admin'] },
        },
        select: { id: true },
      });
      if (!target) throw new ForbiddenException();
    }
    const action = workspaceActions[name];
    if (action) await workspace.assert(action);
    const checkDoc = async (docId: string, action: DocAction) => {
      if (
        canonicalizeDocumentIdentity(docId, workspaceId).docId !== docId ||
        !isOrdinaryWorkspaceDoc(workspaceId, docId)
      )
        throw new ForbiddenException();
      await workspace.doc(docId).assert(action);
    };
    if (
      ['update_comment', 'delete_comment', 'resolve_comment'].includes(name)
    ) {
      const comment = await this.db.comment.findFirst({
        where: { id: String(args.id), workspaceId, deletedAt: null },
        select: { docId: true },
      });
      if (!comment) throw new ForbiddenException();
      await checkDoc(comment.docId, 'Doc.Comments.Read');
      return; // The native comment mutation also enforces authorship/moderation.
    }
    const docId = args.docId ?? args.guid;
    if (typeof docId === 'string') {
      await checkDoc(
        docId,
        docActions[name] ?? (readOnly ? 'Doc.Read' : 'Doc.Update')
      );
    }
    for (const key of [
      'templateDocId',
      'parentDocId',
      'fromParentDocId',
      'toParentDocId',
    ]) {
      if (typeof args[key] === 'string')
        await checkDoc(
          args[key],
          key === 'templateDocId' ? 'Doc.Read' : 'Doc.Update'
        );
    }
    const linked = [args.linkedDocId, args.pageId];
    if (Array.isArray(args.rows)) {
      for (const row of args.rows) linked.push(row?.linkedDocId);
    }
    for (const id of new Set(linked)) {
      if (typeof id === 'string') await checkDoc(id, 'Doc.Read');
    }
    // These handlers inspect or mutate the whole workspace metadata document,
    // which can include titles of documents hidden from ordinary members.
    if ((!action && typeof docId !== 'string') || name === 'list_children') {
      await workspace.assert('Workspace.Users.Manage');
    }
  }
}
