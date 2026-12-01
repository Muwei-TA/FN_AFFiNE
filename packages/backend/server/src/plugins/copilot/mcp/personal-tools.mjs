import { AsyncLocalStorage } from 'node:async_hooks';
import { GraphQLClient } from 'affine-mcp-server/dist/graphqlClient.js';
import {
  connectWorkspaceSocket,
  embeddedSyncOrigin,
  embeddedSyncProtocol,
  joinWorkspace,
  wsUrlFromGraphQLEndpoint,
} from 'affine-mcp-server/dist/ws.js';
import {
  coordinateTool,
  currentDocumentRevision,
  staleDocumentRevision,
} from 'affine-mcp-server/dist/toolCoordination.js';
import { toolAnnotationsFor } from 'affine-mcp-server/dist/toolSurface.js';
import {
  registerBlobTools,
  loadBlobUploadConfig,
} from 'affine-mcp-server/dist/tools/blobStorage.js';
import { registerCommentTools } from 'affine-mcp-server/dist/tools/comments.js';
import { registerDocTools } from 'affine-mcp-server/dist/tools/docs.js';
import { registerHistoryTools } from 'affine-mcp-server/dist/tools/history.js';
import { registerIconTools } from 'affine-mcp-server/dist/tools/icons.js';
import { registerOrganizeTools } from 'affine-mcp-server/dist/tools/organize.js';
import { registerPropertyTools } from 'affine-mcp-server/dist/tools/properties.js';
import { registerWorkspaceTools } from 'affine-mcp-server/dist/tools/workspaces.js';
import { z } from 'zod/v3';
import { zodToJsonSchema } from 'zod-to-json-schema';

const id = z.string().min(1).max(255);
const result = value => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

// Each handler, including upstream WebSocket helpers, sees only the session
// for its invocation. Upstream's process-wide write coordinator remains shared.
const clients = new AsyncLocalStorage();
export function personalTools({
  baseUrl,
  publicUrl = baseUrl,
  syncOrigin = baseUrl,
  version,
  writable,
  withSession,
  authorize,
  listWorkspaces,
  readableDocuments,
  syncProtocol,
}) {
  const tools = [];
  const endpoint = baseUrl + '/graphql';
  const gql = {
    endpoint,
    baseUrl: publicUrl,
    request: (...args) => clients.getStore().request(...args),
    getConnectionAuth: () => clients.getStore().getConnectionAuth(),
  };
  function add(name, title, description, shape, execute) {
    const schema = z.object(shape).strict();
    tools.push({
      name,
      title,
      description,
      inputSchema: zodToJsonSchema(schema, { target: 'jsonSchema7' }),
      async execute(input, options) {
        options.signal.throwIfAborted();
        const args = schema.parse(input);
        return execute(args, options);
      },
    });
  }
  async function asCaller(handler) {
    const protocol = await syncProtocol();
    return embeddedSyncOrigin.run(syncOrigin, () =>
      embeddedSyncProtocol.run(protocol, () =>
        withSession(cookie =>
          clients.run(
            new GraphQLClient({
              endpoint,
              baseUrl,
              headers: { Cookie: cookie, 'x-affine-version': version },
            }),
            handler
          )
        )
      )
    );
  }

  add(
    'list_workspaces',
    'List workspaces',
    'List your current workspaces and roles.',
    { includeProfile: z.boolean().optional().default(true) },
    async ({ includeProfile }) => result(await listWorkspaces(includeProfile))
  );
  add(
    'get_capabilities',
    'Get capabilities',
    'List tools available with this personal credential.',
    {},
    () =>
      result({ version: '3.16.0', enabledTools: tools.map(tool => tool.name) })
  );
  const server = {
    registerTool(name, definition, handler) {
      // Account administration and workspace creation use a different scope.
      if (
        ['list_workspaces', 'get_capabilities', 'create_workspace'].includes(
          name
        )
      )
        return;
      const readOnly = toolAnnotationsFor(name).readOnlyHint;
      if (!readOnly && !writable) return;
      const shape = definition.inputSchema ?? {};
      const targetKey = [
        'get_workspace',
        'update_workspace',
        'delete_workspace',
      ].includes(name)
        ? 'id'
        : 'workspaceId';
      if (['delete_doc', 'trash_doc', 'restore_doc'].includes(name)) {
        const legacyHandler = handler;
        handler = async (args, extra) => {
          if (embeddedSyncProtocol.getStore() !== 2)
            return legacyHandler(args, extra);
          const { workspaceId, docId, expectedRevision } = args;
          if (name === 'delete_doc' && args.confirmDocId !== docId)
            throw new Error('confirmDocId must match docId.');
          if (expectedRevision !== undefined) {
            const revision = await currentDocumentRevision(
              gql,
              workspaceId,
              docId
            );
            if (expectedRevision !== revision)
              return staleDocumentRevision(
                workspaceId,
                docId,
                expectedRevision,
                revision
              );
          }
          const lifecycle = name.split('_')[0];
          const { cookie } = await gql.getConnectionAuth();
          const socket = await connectWorkspaceSocket(
            wsUrlFromGraphQLEndpoint(endpoint),
            cookie
          );
          try {
            await joinWorkspace(socket, workspaceId, version);
            const ack = await socket
              .timeout(10000)
              .emitWithAck('space:doc-lifecycle', {
                spaceType: 'workspace',
                spaceId: workspaceId,
                docId,
                lifecycle,
              });
            if (!ack?.data || ack.error)
              throw new Error(
                ack?.error?.message ?? 'Document lifecycle change failed'
              );
            return result({ workspaceId, docId, lifecycle, ...ack.data });
          } finally {
            socket.disconnect();
          }
        };
      }
      const coordinated = coordinateTool(name, shape, handler, {
        gql,
        endpoint,
      });
      add(
        name,
        definition.title,
        definition.description,
        {
          ...coordinated.inputSchema,
          [targetKey]: id,
        },
        async (args, extra) => {
          const workspaceId = args[targetKey];
          await authorize(name, workspaceId, args, readOnly);
          extra.signal.throwIfAborted();
          const input = { ...args };
          // Some comment mutations accept only a comment ID in their GraphQL input.
          if (!(targetKey in shape)) delete input[targetKey];
          return asCaller(() => coordinated.handler(input, extra));
        }
      );
    },
  };
  const defaults = {
    listDocuments(workspaceId, { first, offset, after }) {
      return gql.request(
        'query($workspaceId:String!,$pagination:PaginationInput!){workspace(id:$workspaceId){docs:recentlyUpdatedDocs(pagination:$pagination){totalCount pageInfo{hasNextPage hasPreviousPage startCursor endCursor} edges{cursor node{workspaceId id title summary createdAt updatedAt public defaultRole}}}}}',
        { workspaceId, pagination: { first, offset, after } }
      );
    },
    async readablePages(workspaceId, pages) {
      const metadata = new Map(pages.map(page => [page.id, page]));
      return (
        await readableDocuments(workspaceId, embeddedSyncProtocol.getStore())
      ).map(row => {
        const page = metadata.get(row.id);
        return {
          ...page,
          ...row,
          title: row.title ?? page?.title ?? null,
          inTrash: row.inTrash ?? page?.inTrash ?? false,
        };
      });
    },
  };
  registerWorkspaceTools(server, gql);
  registerDocTools(server, gql, defaults);
  registerCommentTools(server, gql, defaults);
  registerHistoryTools(server, gql, defaults);
  registerOrganizeTools(server, gql, defaults);
  registerPropertyTools(server, gql, defaults);
  registerIconTools(server, gql, defaults);
  registerBlobTools(server, gql, loadBlobUploadConfig({}), defaults);

  add(
    'list_members',
    'List workspace members',
    'Find members and their roles by workspace.',
    {
      workspaceId: id,
      query: z.string().max(255).optional(),
      skip: z.number().int().nonnegative().default(0),
      take: z.number().int().min(1).max(100).default(20),
    },
    async args => {
      await authorize('list_members', args.workspaceId, args, true);
      return asCaller(async () =>
        result(
          (
            await gql.request(
              'query($workspaceId:String!,$query:String,$skip:Int!,$take:Int!){workspace(id:$workspaceId){members(query:$query,skip:$skip,take:$take){id name email role status}}}',
              args
            )
          ).workspace.members
        )
      );
    }
  );
  if (writable) {
    add(
      'invite_members',
      'Invite members',
      'Invite members to a workspace you manage.',
      {
        workspaceId: id,
        emails: z.array(z.string().email()).min(1).max(100),
      },
      async args => {
        await authorize('invite_members', args.workspaceId, args, false);
        return asCaller(async () =>
          result(
            await gql.request(
              'mutation($workspaceId:String!,$emails:[String!]!){inviteMembers(workspaceId:$workspaceId,emails:$emails){email inviteId error}}',
              args
            )
          )
        );
      }
    );
    add(
      'set_member_role',
      'Set member role',
      'Assign an active member as administrator or collaborator.',
      {
        workspaceId: id,
        userId: id,
        permission: z.enum(['Admin', 'Collaborator']),
      },
      async args => {
        await authorize('set_member_role', args.workspaceId, args, false);
        return asCaller(async () =>
          result(
            await gql.request(
              'mutation($workspaceId:String!,$userId:String!,$permission:Permission!){grantMember(workspaceId:$workspaceId,userId:$userId,permission:$permission)}',
              args
            )
          )
        );
      }
    );
  }
  return tools;
}
