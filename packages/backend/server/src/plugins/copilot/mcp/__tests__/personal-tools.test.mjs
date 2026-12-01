import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Server } from 'socket.io';
import * as Y from 'yjs';
import { personalTools } from '../personal-tools.mjs';

const discovery = writable =>
  personalTools({
    baseUrl: 'http://127.0.0.1:3010',
    writable,
    withSession() {
      throw new Error('Discovery must not issue a session');
    },
    authorize() {
      throw new Error('Workspace access denied');
    },
  });
test('personal discovery exposes workspace tools subject to the credential mode', () => {
  const read = discovery(false).map(tool => tool.name);
  const write = discovery(true).map(tool => tool.name);
  for (const name of [
    'list_workspaces',
    'read_doc',
    'get_blob',
    'list_comments',
    'read_database_cells',
  ]) {
    assert.ok(read.includes(name), name);
  }
  for (const name of [
    'append_block',
    'upload_blob',
    'invite_members',
    'set_member_role',
  ]) {
    assert.ok(write.includes(name), name);
    assert.ok(!read.includes(name), name);
  }
  assert.ok(!write.includes('sign_in'));
  assert.equal(new Set(write).size, write.length);
});
test('workspace tools require a target and check access before obtaining a session', async () => {
  const tool = discovery(true).find(tool => tool.name === 'read_doc');
  assert.ok(tool.inputSchema.required.includes('workspaceId'));
  await assert.rejects(
    tool.execute(
      { workspaceId: 'outside', docId: 'doc' },
      { signal: new AbortController().signal }
    ),
    /access denied/
  );
});

test('concurrent users send their own session to GraphQL and to source-scoped blob reads', async t => {
  const requests = [];
  const http = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ path: request.url, cookie: request.headers.cookie });
    if (request.url.includes('/blobs/')) {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.end(Buffer.from([0, 1]));
      return;
    }
    const { variables } = JSON.parse(Buffer.concat(chunks));
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        data: {
          workspace: {
            comments: {
              totalCount: 1,
              edges: [{ node: { id: variables.docId } }],
            },
          },
        },
      })
    );
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => http.close(resolve)));
  const toolFor = (user, name) =>
    personalTools({
      baseUrl: `http://127.0.0.1:${http.address().port}/affine`,
      version: '0.27.5',
      publicUrl: 'https://example.invalid/affine',
      writable: false,
      syncProtocol: async () => 2,
      withSession: fn => fn(`affine_session=${user}`),
      authorize(_name, workspaceId) {
        assert.equal(workspaceId, user);
      },
    }).find(tool => tool.name === name);
  const options = { signal: new AbortController().signal };
  await Promise.all(
    ['a', 'b'].map(user =>
      toolFor(user, 'list_comments').execute(
        { workspaceId: user, docId: 'visible' },
        options
      )
    )
  );
  const blob = toolFor('a', 'get_blob');
  await assert.rejects(
    blob.execute({ workspaceId: 'a', key: 'image' }, options)
  );
  const read = await blob.execute(
    { workspaceId: 'a', docId: 'visible', key: 'image' },
    options
  );
  assert.equal(read.content[1].type, 'image');
  assert.deepEqual(
    requests.sort(
      (a, b) => a.cookie.localeCompare(b.cookie) || a.path.localeCompare(b.path)
    ),
    [
      {
        path: '/affine/api/workspaces/a/blobs/v1/image?sourceType=currentDoc&docId=visible',
        cookie: 'affine_session=a',
      },
      { path: '/affine/graphql', cookie: 'affine_session=a' },
      { path: '/affine/graphql', cookie: 'affine_session=b' },
    ]
  );
});

test('title search filters hidden metadata before counting and pagination on active workspaces', async t => {
  const doc = new Y.Doc();
  const pages = new Y.Array();
  doc.getMap('meta').set('pages', pages);
  for (const id of ['hidden', 'allowed']) {
    const page = new Y.Map();
    page.set('id', id);
    page.set('title', 'Project');
    pages.push([page]);
  }
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  doc.destroy();
  const io = new Server();
  const http = createServer();
  io.attach(http);
  io.on('connection', socket => {
    socket.on('space:join-batch', ({ protocolVersion }, ack) =>
      ack({ data: { success: protocolVersion === 2, protocolVersion } })
    );
    socket.on('space:load-doc', (_input, ack) =>
      ack({ data: { missing: update } })
    );
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => io.close(resolve)));
  const search = personalTools({
    baseUrl: `http://127.0.0.1:${http.address().port}`,
    publicUrl: 'https://team.example',
    version: '0.27.5',
    writable: false,
    syncProtocol: async () => 2,
    withSession: fn => fn('affine_session=caller'),
    authorize: async () => {},
    readableDocuments: async () => [
      { id: 'allowed', title: 'Project' },
      { id: 'added', title: 'Project' },
    ],
  }).find(tool => tool.name === 'search_docs');
  const result = await search.execute(
    { workspaceId: 'workspace', query: 'Project', limit: 1 },
    { signal: new AbortController().signal }
  );
  const data = JSON.parse(result.content[0].text);
  assert.equal(data.totalCount, 2);
  assert.equal(data.nextOffset, 1);
  assert.equal(data.results[0].docId, 'added');
  assert.equal(
    data.results[0].url,
    'https://team.example/workspace/workspace/added'
  );
});

test('active workspaces register new documents with a create intent and use native lifecycle changes', async t => {
  const pushes = [];
  const actions = [];
  const root = new Y.Doc();
  const gqlHttp = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: { currentUser: { id: 'caller' } } }));
  });
  await new Promise(resolve => gqlHttp.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => gqlHttp.close(resolve)));
  const http = createServer();
  const io = new Server(http);
  io.on('connection', socket => {
    socket.on('space:join-batch', ({ protocolVersion }, ack) =>
      ack({ data: { success: protocolVersion === 2, protocolVersion } })
    );
    socket.on('space:load-doc', ({ docId }, ack) => {
      ack({
        data:
          docId === 'ws'
            ? {
                missing: Buffer.from(Y.encodeStateAsUpdate(root)).toString(
                  'base64'
                ),
              }
            : {},
      });
    });
    socket.on('space:doc-lifecycle', ({ spaceId, docId, lifecycle }, ack) => {
      actions.push([spaceId, docId, lifecycle]);
      ack({ data: { timestamp: 2 } });
    });
    socket.on('space:push-doc-update', (payload, ack) => {
      if (payload.docId === 'ws')
        Y.applyUpdate(root, Buffer.from(payload.update, 'base64'));
      pushes.push(payload);
      ack({ data: { accepted: true, created: true, timestamp: 1 } });
    });
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => io.close(resolve)));
  const tools = personalTools({
    baseUrl: `http://127.0.0.1:${gqlHttp.address().port}`,
    syncOrigin: `http://127.0.0.1:${http.address().port}`,
    version: '0.27.5',
    writable: true,
    syncProtocol: async () => 2,
    authorize: async () => {},
    withSession: fn => fn('affine_session=caller'),
  });
  const exec = (name, args) =>
    tools
      .find(tool => tool.name === name)
      .execute(
        { workspaceId: 'ws', ...args },
        { signal: new AbortController().signal }
      );
  const created = await exec('create_doc', { title: 'Project' });
  const id = created.structuredContent.docId;
  assert.ok(id);
  assert.deepEqual(
    pushes.map(({ docId, intent }) => ({ docId, intent })),
    [
      { docId: id, intent: 'create' },
      { docId: 'ws', intent: 'update' },
    ]
  );
  const properties = await exec('list_doc_properties', { docId: id });
  assert.equal(JSON.parse(properties.content[0].text).docId, id);
  await exec('trash_doc', { docId: id });
  await exec('restore_doc', { docId: id });
  await assert.rejects(
    exec('delete_doc', { docId: id, confirmDocId: 'different' })
  );
  await exec('delete_doc', { docId: id, confirmDocId: id });
  assert.deepEqual(
    actions,
    ['trash', 'restore', 'delete'].map(op => ['ws', id, op])
  );
});

test('list_docs preserves the authorized page and both generations of trash metadata', async t => {
  const root = new Y.Doc();
  const pages = new Y.Array();
  root.getMap('meta').set('pages', pages);
  const page = new Y.Map();
  page.set('id', 'visible');
  page.set('inTrash', true);
  pages.push([page]);
  const http = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { query } = JSON.parse(Buffer.concat(chunks));
    assert.match(query, /recentlyUpdatedDocs/);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        data: {
          workspace: {
            docs: {
              totalCount: 1,
              pageInfo: { hasNextPage: false },
              edges: [
                { cursor: 'page', node: { id: 'visible', workspaceId: 'ws' } },
              ],
            },
          },
        },
      })
    );
  });
  const io = new Server(http);
  io.on('connection', socket => {
    socket.on('space:join-batch', ({ protocolVersion }, ack) =>
      ack({ data: { success: true, protocolVersion } })
    );
    socket.on('space:load-doc', (_req, ack) =>
      ack({
        data: {
          missing: Buffer.from(Y.encodeStateAsUpdate(root)).toString('base64'),
        },
      })
    );
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => io.close(resolve)));
  for (const protocol of [1, 2]) {
    const tool = personalTools({
      baseUrl: `http://127.0.0.1:${http.address().port}`,
      writable: false,
      syncProtocol: async () => protocol,
      withSession: fn => fn('affine_session=caller'),
      authorize: async () => {},
      readableDocuments: async (_, actualProtocol) => {
        assert.equal(actualProtocol, protocol);
        return [{ id: 'visible', inTrash: protocol === 2 ? false : undefined }];
      },
    }).find(tool => tool.name === 'list_docs');
    const output = await tool.execute(
      { workspaceId: 'ws' },
      { signal: new AbortController().signal }
    );
    const { totalCount, edges } = JSON.parse(output.content[0].text);
    assert.equal(totalCount, 1);
    assert.deepEqual(edges[0].node, {
      id: 'visible',
      workspaceId: 'ws',
      title: null,
      tags: [],
      inTrash: protocol === 1,
    });
  }
});
