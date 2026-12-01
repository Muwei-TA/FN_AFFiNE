import '../../plugins/copilot';

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  createCopilotMessageMutation,
  createMcpCredentialMutation,
  McpAccessMode as GraphqlMcpAccessMode,
  mcpCredentialsQuery,
  revokeMcpCredentialMutation,
  rotateMcpCredentialMutation,
} from '@affine/graphql';
import { McpAccessMode, PrismaClient } from '@prisma/client';
import type { TestFn } from 'ava';
import ava from 'ava';

import { ServerFeature, ServerService } from '../../core';
import { BackendRuntimeProvider } from '../../core/backend-runtime';
import { Models, WorkspaceRole } from '../../models';
import { processImage } from '../../native';
import { McpCredentialService } from '../../plugins/copilot/mcp/credential';
import { WorkspaceMcpProvider } from '../../plugins/copilot/mcp/provider';
import { CopilotStorage } from '../../plugins/copilot/storage';
import { installMockCopilotRuntime } from '../mocks';
import {
  acceptInviteById,
  createTestingApp,
  createWorkspace,
  type TestingApp,
} from '../utils';
import {
  chatWithImages,
  chatWithText,
  createCopilotMessage,
  createCopilotSession,
  getCopilotSession,
  getHistories,
  sse2array,
} from '../utils/copilot';

type Context = {
  app: TestingApp;
  restoreRuntime: () => void;
};

const test = ava.serial as TestFn<Context>;

test.before(async t => {
  const restoreRuntime = installMockCopilotRuntime();
  t.context = {
    app: await createTestingApp(),
    restoreRuntime,
  };
});

test.beforeEach(async t => {
  await t.context.app.initTestingDB();
  await t.context.app
    .get(BackendRuntimeProvider)
    .activateWorkspaceLifecycleV1();
});

test.after.always(async t => {
  t.context.restoreRuntime?.();
  await t.context.app?.close();
});

test('disabled copilot hides its server feature and rejects every API transport', async t => {
  const { app } = t.context;
  const server = app.get(ServerService);
  await app.signupV1();
  const workspace = await createWorkspace(app);

  await server.updateConfig(null, [
    { module: 'copilot', key: 'enabled', value: false },
  ]);
  try {
    t.false(server.features.includes(ServerFeature.Copilot));
    await t.throwsAsync(
      createCopilotSession(
        app,
        workspace.id,
        randomUUID(),
        'Chat With AFFiNE AI'
      )
    );
    await app.GET('/api/copilot/unsplash/photos').expect(403);
    await app
      .POST(`/api/workspaces/${workspace.id}/mcp`)
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      .expect(403);
    await t.throwsAsync(
      app.gql({
        query: mcpCredentialsQuery,
        variables: { workspaceId: workspace.id },
      })
    );
    await t.throwsAsync(
      app.gql({
        query: createMcpCredentialMutation,
        variables: {
          input: {
            workspaceId: workspace.id,
            name: 'disabled',
            accessMode: GraphqlMcpAccessMode.READ_ONLY,
            expirationDays: 90,
          },
        },
      })
    );
    await t.throwsAsync(
      app.gql({
        query: rotateMcpCredentialMutation,
        variables: {
          id: randomUUID(),
          workspaceId: workspace.id,
          expirationDays: 90,
        },
      })
    );
    await t.throwsAsync(
      app.gql({
        query: revokeMcpCredentialMutation,
        variables: { id: randomUUID(), workspaceId: workspace.id },
      })
    );
  } finally {
    await server.updateConfig(null, [
      { module: 'copilot', key: 'enabled', clear: true },
    ]);
  }
});

test('session, message, local context restriction and durable history share one public contract', async t => {
  const { app } = t.context;
  await app.signupV1();
  const workspace = await createWorkspace(app);
  const docId = randomUUID();
  const sessionId = await createCopilotSession(
    app,
    workspace.id,
    docId,
    'Chat With AFFiNE AI'
  );

  t.deepEqual(await getCopilotSession(app, workspace.id, sessionId), {
    id: sessionId,
    docId,
    parentSessionId: null,
    pinned: false,
    promptName: 'Chat With AFFiNE AI',
  });

  const token = await createCopilotMessage(app, sessionId, 'hello');
  const [beforeStream] = await getHistories(app, {
    workspaceId: workspace.id,
    docId,
  });
  t.is(beforeStream.sessionId, sessionId);
  t.deepEqual(beforeStream.messages, []);

  t.is(
    await chatWithText(app, sessionId, token),
    'generate text to text stream'
  );
  t.is(
    await chatWithText(app, sessionId, token),
    'generate text to text stream'
  );
  const [history] = await getHistories(app, {
    workspaceId: workspace.id,
    docId,
  });
  t.deepEqual(
    history.messages.map(message => [message.role, message.content]),
    [
      ['user', 'hello'],
      ['assistant', 'generate text to text stream'],
      ['assistant', 'generate text to text stream'],
    ]
  );
  t.is(history.messages.filter(message => message.role === 'user').length, 1);
  t.not(history.messages[0].id, token);

  const attachment = Buffer.from('canonical attachment');
  const attachmentKey = createHash('sha256')
    .update(attachment)
    .digest('base64url');
  const attachmentPath = `/api/copilot/chat/${sessionId}/attachments/${attachmentKey}?workspaceId=${workspace.id}&mimeType=text%2Fplain&fileName=note.txt`;
  const attachmentUpload = await app
    .PUT(attachmentPath)
    .set('content-type', 'application/octet-stream')
    .send(attachment)
    .expect(200);
  const attachmentRead = await app.GET(attachmentUpload.body.url).expect(200);
  t.snapshot({
    upload: {
      url: attachmentUpload.body.url
        .replace(sessionId, ':session')
        .replace(workspace.id, ':workspace'),
    },
    read: {
      body: attachmentRead.text,
      contentType: attachmentRead.headers['content-type'],
      contentLength: attachmentRead.headers['content-length'],
      cacheControl: attachmentRead.headers['cache-control'],
    },
  });

  const webp = await processImage(
    readFileSync(resolve(process.cwd(), '../../../tests/fixtures/blue.png')),
    1536,
    true
  );
  const normalized = await processImage(webp, 1536, true);
  const { createCopilotMessage: imageMessage } = await app.gql({
    query: createCopilotMessageMutation,
    variables: {
      options: {
        sessionId,
        content: 'Translate the document containing this image.',
        blobs: [
          new File([new Uint8Array(webp)], 'image.webp', {
            type: 'image/webp',
          }),
        ],
      },
    },
  });
  t.truthy(imageMessage);
  const imageKey = createHash('sha256').update(normalized).digest('base64url');
  const imageRead = await app
    .GET(
      app
        .get(CopilotStorage)
        .sessionAttachmentUrl(sessionId, workspace.id, imageKey, 'image.webp')
    )
    .expect(200);
  t.is(imageRead.headers['content-type'], 'image/webp');
  t.deepEqual(imageRead.body, normalized);

  const invalidImage = await app
    .POST('/graphql')
    .set('x-operation-name', createCopilotMessageMutation.op)
    .field(
      'operations',
      JSON.stringify({
        query: createCopilotMessageMutation.query,
        variables: {
          options: { sessionId, content: 'Invalid image', blobs: [null] },
        },
      })
    )
    .field('map', JSON.stringify({ '0': ['variables.options.blobs.0'] }))
    .attach('0', Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPbroken'), {
      filename: 'invalid.webp',
      contentType: 'image/webp',
    })
    .expect(200);
  t.is(invalidImage.body.errors?.[0]?.extensions.status, 400);
  t.is(invalidImage.body.errors?.[0]?.extensions.name, 'BAD_REQUEST');
  t.regex(invalidImage.body.errors?.[0]?.message, /^Invalid image:/);

  const localWorkspaceId = randomUUID();
  const localSessionId = await createCopilotSession(
    app,
    localWorkspaceId,
    null,
    'Chat With AFFiNE AI'
  );
  t.truthy(await createCopilotMessage(app, localSessionId, 'local hello'));
  const localContextResponse = await app
    .POST('/graphql')
    .set('x-operation-name', createCopilotMessageMutation.op)
    .send({
      query: createCopilotMessageMutation.query,
      variables: {
        options: {
          sessionId: localSessionId,
          content: 'local context',
          params: {
            scopeSelectors: [{ kind: 'document', id: randomUUID() }],
          },
        },
      },
    })
    .expect(200);
  t.is(
    localContextResponse.body.errors?.[0]?.message,
    "Local workspaces don't support attachments or references."
  );
  await t.throwsAsync(
    app.gql({
      query: createCopilotMessageMutation,
      variables: {
        options: {
          sessionId: localSessionId,
          content: 'local attachment',
          blobs: [new File(['attachment'], 'attachment.txt')],
        },
      },
    }),
    {
      message: "Local workspaces don't support attachments or references.",
    }
  );
  const localAttachmentUpload = await app
    .PUT(
      `/api/copilot/chat/${localSessionId}/attachments/${attachmentKey}?workspaceId=${localWorkspaceId}&mimeType=text%2Fplain`
    )
    .set('content-type', 'application/octet-stream')
    .send(attachment);
  t.is(localAttachmentUpload.status, 400);
});

test('chat and history endpoints reject a different user', async t => {
  const { app } = t.context;
  const owner = await app.signupV1();
  const workspace = await createWorkspace(app);
  const sessionId = await createCopilotSession(
    app,
    workspace.id,
    randomUUID(),
    'Chat With AFFiNE AI'
  );
  const token = await createCopilotMessage(app, sessionId, 'private');
  await app.signupV1();

  await t.throwsAsync(chatWithText(app, sessionId, token));
  await t.throwsAsync(getHistories(app, { workspaceId: workspace.id }));

  await app.switchUser(owner);
  t.is(
    await chatWithText(app, sessionId, token),
    'generate text to text stream'
  );
});

test('image SSE emits persisted attachment events for action sessions', async t => {
  const { app } = t.context;
  await app.signupV1();
  const workspace = await createWorkspace(app);
  const sessionId = await createCopilotSession(
    app,
    workspace.id,
    randomUUID(),
    'Generate image'
  );
  const token = await createCopilotMessage(app, sessionId, 'Panda');

  const events = sse2array(await chatWithImages(app, sessionId, token));
  const attachment = events.find(event => event.event === 'attachment');
  t.truthy(attachment?.data);
});

test('MCP credentials remain endpoint-bound through rotate, revoke and expiry', async t => {
  const { app } = t.context;
  const credentials = app.get(McpCredentialService);
  const db = app.get(PrismaClient);
  const models = app.get(Models);
  const provider = app.get(WorkspaceMcpProvider);
  const user = await models.user.create({
    email: `mcp-${randomUUID()}@affine.pro`,
    password: '123456',
  });
  const target = await models.workspace.create(user.id);
  const other = await models.workspace.create(user.id);
  const issued = await credentials.create({
    userId: user.id,
    workspaceId: target.id,
    name: 'Claude Desktop',
    accessMode: McpAccessMode.READ_ONLY,
    expirationDays: 90,
  });

  t.like(await credentials.authenticate(issued.token, target.id), {
    userId: user.id,
    workspaceId: target.id,
    accessMode: McpAccessMode.READ_ONLY,
  });
  await t.throwsAsync(credentials.authenticate(issued.token, other.id));
  await t.throwsAsync(credentials.authenticate(issued.token, null));
  const personal = await credentials.create({
    userId: user.id,
    workspaceId: null,
    name: 'Personal account',
    accessMode: McpAccessMode.READ_ONLY,
    expirationDays: 30,
  });
  await t.throwsAsync(credentials.authenticate(personal.token, target.id));
  t.is((await credentials.authenticate(personal.token, null)).userId, user.id);
  const discovery = await app
    .POST('/api/mcp')
    .set('Authorization', `Bearer ${personal.token}`)
    .send({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'list_workspaces', arguments: {} },
    })
    .expect(200);
  const workspaces = JSON.parse(discovery.body.result.content[0].text) as {
    id: string;
  }[];
  t.deepEqual(
    workspaces.map(workspace => workspace.id).sort(),
    [target.id, other.id].sort()
  );
  await credentials.revoke(personal.credential.id, user.id, null);
  await t.throwsAsync(credentials.authenticate(personal.token, null));
  const response = await app
    .POST(`/api/workspaces/${target.id}/mcp`)
    .set('Authorization', `Bearer ${issued.token}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    .expect(200);
  t.like(response.body, { jsonrpc: '2.0', id: 1 });
  t.deepEqual(
    (await provider.for(user.id, target.id, McpAccessMode.READ_ONLY)).tools.map(
      tool => tool.name
    ),
    ['read_document', 'doc_search']
  );

  const rotated = await credentials.rotate(
    issued.credential.id,
    user.id,
    target.id,
    30
  );
  t.like((await credentials.list(user.id, target.id))[0], {
    status: 'ROTATING',
  });
  await credentials.authenticate(issued.token, target.id);
  await credentials.revoke(rotated.credential.id, user.id, target.id);
  await t.throwsAsync(credentials.authenticate(issued.token, target.id));
  await t.throwsAsync(credentials.authenticate(rotated.token, target.id));

  const disabled = await credentials.create({
    userId: user.id,
    workspaceId: target.id,
    name: 'Disabled user',
    accessMode: McpAccessMode.READ_ONLY,
    expirationDays: 30,
  });
  await db.user.update({ where: { id: user.id }, data: { disabled: true } });
  await t.throwsAsync(credentials.authenticate(disabled.token, target.id));
  await db.user.update({ where: { id: user.id }, data: { disabled: false } });
  await db.mcpCredential.update({
    where: { id: disabled.credential.id },
    data: { expiresAt: new Date(0) },
  });
  await t.throwsAsync(credentials.authenticate(disabled.token, target.id));
});

test('one personal credential follows the caller across workspace membership changes', async t => {
  const { app } = t.context;
  const models = app.get(Models);
  const credentials = app.get(McpCredentialService);
  const user = await models.user.create({
    email: `caller-${randomUUID()}@example.com`,
    password: '123456',
  });
  const peer = await models.user.create({
    email: `peer-${randomUUID()}@example.com`,
    password: '123456',
  });
  const first = await models.workspace.create(user.id);
  const second = await models.workspace.create(user.id);
  const shared = await models.workspace.create(peer.id);
  const token = (
    await credentials.create({
      userId: user.id,
      workspaceId: null,
      name: 'Personal',
      accessMode: McpAccessMode.READ_WRITE,
      expirationDays: 30,
    })
  ).token;
  const call = async (
    name: string,
    args: Record<string, unknown>,
    bearer = token
  ) =>
    (
      await app
        .POST('/api/mcp')
        .set('Authorization', `Bearer ${bearer}`)
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        })
        .expect(200)
    ).body;
  for (const { id } of [first, second]) {
    const response = await call('list_members', { workspaceId: id });
    t.is(JSON.parse(response.result.content[0].text)[0].id, user.id);
  }
  if (env.selfhosted) {
    await app.get(PrismaClient).user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date() },
    });
    for (const { id } of [first, second]) {
      for (let n = 0; n < 4; n++) {
        const existing = await models.user.create({
          email: `existing-${randomUUID()}@example.com`,
          password: '123456',
        });
        await models.workspaceMember.setActive(
          id,
          existing.id,
          WorkspaceRole.Collaborator
        );
      }
      const invitee = await app.signupV1();
      const emails = [invitee.email];
      const invitation = await call('invite_members', {
        workspaceId: id,
        emails,
      });
      t.falsy(invitation.error, JSON.stringify(invitation.error));
      const { inviteMembers } = JSON.parse(invitation.result.content[0].text);
      t.is(inviteMembers.length, emails.length);
      t.true(
        inviteMembers.every(
          (entry: { inviteId?: string; error?: string }) =>
            entry.inviteId && !entry.error
        )
      );
      t.true(await acceptInviteById(app, id, inviteMembers[0].inviteId));
      t.is(
        await app.get(PrismaClient).workspaceMember.count({
          where: { workspaceId: id, state: 'active' },
        }),
        6
      );
    }
    const colleague = await models.user.create({
      email: `admin-${randomUUID()}@example.com`,
      password: '123456',
    });
    for (const member of [peer, colleague]) {
      await models.workspaceMember.setActive(
        first.id,
        member.id,
        WorkspaceRole.Collaborator
      );
      const assigned = await call('set_member_role', {
        workspaceId: first.id,
        userId: member.id,
        permission: 'Admin',
      });
      t.falsy(assigned.error, JSON.stringify(assigned.error));
    }
    t.is(
      await app.get(PrismaClient).workspaceMember.count({
        where: { workspaceId: first.id, role: 'admin', state: 'active' },
      }),
      2
    );
    const admins = await Promise.all(
      [peer, colleague].map(
        async account =>
          (
            await credentials.create({
              userId: account.id,
              workspaceId: null,
              name: 'Administrator access',
              accessMode: McpAccessMode.READ_WRITE,
              expirationDays: 30,
            })
          ).token
      )
    );
    const canManage = async (bearer: string) => {
      const access = await call('list_workspaces', {}, bearer);
      const workspaces: { id: string; permissions: Record<string, boolean> }[] =
        JSON.parse(access.result.content[0].text);
      return workspaces.find(entry => entry.id === first.id)?.permissions[
        'Workspace.Users.Manage'
      ];
    };
    t.true(await canManage(admins[0]));
    t.true(await canManage(admins[1]));
    const demote = await call('set_member_role', {
      workspaceId: first.id,
      userId: peer.id,
      permission: 'Collaborator',
    });
    t.falsy(demote.error);
    t.false(await canManage(admins[0]));
    t.true(await canManage(admins[1]));
    const content = 'personal attachment';
    const upload = await call('upload_blob', {
      workspaceId: first.id,
      content,
      filename: 'report.txt',
      contentType: 'text/plain',
    });
    t.falsy(upload.error, JSON.stringify(upload.error));
    t.falsy(upload.result.isError, JSON.stringify(upload.result.content));
    t.like(upload.result.structuredContent, {
      filename: 'report.txt',
      key: createHash('sha256').update(content).digest('base64url'),
    });
    const created = await call('create_doc', {
      workspaceId: first.id,
      title: 'MCP integration',
    });
    t.falsy(created.error, JSON.stringify(created.error));
    t.falsy(created.result.isError, JSON.stringify(created.result.content));
    const docId = created.result.structuredContent.docId;
    t.truthy(docId);
    for (const name of ['list_doc_properties', 'trash_doc', 'restore_doc']) {
      const response = await call(name, { workspaceId: first.id, docId });
      t.falsy(response.error, JSON.stringify(response.error));
      t.falsy(response.result.isError, JSON.stringify(response.result.content));
    }
  }
  t.truthy((await call('list_members', { workspaceId: shared.id })).error);
  await models.workspaceMember.setActive(
    shared.id,
    user.id,
    WorkspaceRole.Collaborator
  );
  const visible = JSON.parse(
    (await call('list_workspaces', {})).result.content[0].text
  ) as { id: string }[];
  t.true(visible.some(entry => entry.id === shared.id));
  t.truthy((await call('list_members', { workspaceId: shared.id })).result);
  t.truthy(
    (
      await call('set_member_role', {
        workspaceId: shared.id,
        userId: user.id,
        permission: 'Admin',
      })
    ).error
  );
  await app.get(PrismaClient).workspaceMember.deleteMany({
    where: { workspaceId: shared.id, userId: user.id },
  });
  t.truthy((await call('list_members', { workspaceId: shared.id })).error);
});

test('expired and closed invitations are excluded from member lists and seat counts', async t => {
  const { app } = t.context;
  await app.signupV1();
  const workspace = await createWorkspace(app);
  const db = app.get(PrismaClient);
  for (const [status, expiresAt] of [
    ['waiting_seat', new Date(0)],
    ['revoked', null],
  ] as const) {
    const invitee = await app.createUser();
    await db.workspaceInvitation.create({
      data: {
        workspaceId: workspace.id,
        inviteeUserId: invitee.id,
        normalizedEmail: invitee.email,
        kind: 'email',
        status,
        expiresAt,
      },
    });
  }
  const { workspace: snapshot } =
    await app.gql(`query { workspace(id: "${workspace.id}") {
    memberCount quota { memberCount } members { id } } }`);
  t.is(snapshot.memberCount, 1);
  t.is(snapshot.quota.memberCount, 1);
  t.is(snapshot.members.length, 1);
});

test('cached seat usage follows an invitation across natural expiry', async t => {
  const { app } = t.context;
  await app.signupV1();
  const workspace = await createWorkspace(app);
  const invitee = await app.createUser();
  const expiresAt = new Date(Date.now() + 2500);
  await app
    .get(PrismaClient)
    .workspaceInvitation.create({
      data: {
        workspaceId: workspace.id,
        inviteeUserId: invitee.id,
        kind: 'email',
        status: 'waiting_seat',
        expiresAt,
      },
    });
  const readCounts = async () => {
    const { workspace: w } = await app.gql(
      `query {workspace(id: "${workspace.id}"){memberCount quota{memberCount}}}`
    );
    return [w.memberCount, w.quota.memberCount];
  };
  t.deepEqual(await readCounts(), [2, 2]);
  await new Promise(resolve =>
    setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now()) + 25)
  );
  t.deepEqual(await readCounts(), [1, 1]);
});
