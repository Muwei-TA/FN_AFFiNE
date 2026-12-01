import { randomUUID } from 'node:crypto';

import {
  acceptInviteByInviteIdMutation,
  approveWorkspaceTeamMemberMutation,
  createCommentMutation,
  createInviteLinkMutation,
  DocMode,
  DocRole,
  getWorkspaceQuery,
  grantDocUserRolesMutation,
  inviteByEmailsMutation,
  listNotificationsQuery,
  mentionUserMutation,
  refreshMemberInvitationMutation,
  revokeInviteLinkMutation,
  revokeMemberPermissionMutation,
  WorkspaceInviteLinkExpireTime,
} from '@affine/graphql';
import { PrismaClient } from '@prisma/client';
import Sinon from 'sinon';
import supertest from 'supertest';

import { ConfigModule } from '../../../base/config';
import { Mailer } from '../../../core/mail';
import { MailSender } from '../../../core/mail/sender';
import { PermissionService } from '../../../core/permission';
import { WorkspaceService } from '../../../core/workspaces/service';
import { DeploymentType } from '../../../env';
import { Mockers, MockMailer } from '../../mocks';
import { parseCookies } from '../../utils';
import { createApp, e2e } from '../test';

e2e.serial(
  'NAS joins by email or approval and rotates password sessions without SMTP',
  async t => {
    const previous = env.DEPLOYMENT_TYPE;
    Object.assign(env, { DEPLOYMENT_TYPE: DeploymentType.Selfhosted });
    const mailer = new MockMailer();
    mailer.configured = false;
    t.teardown(() => {
      Object.assign(env, { DEPLOYMENT_TYPE: previous });
    });
    await using nas = await createApp({
      imports: [
        ConfigModule.override({
          redis: { ioredis: { keyPrefix: 'nas-invites:' } },
        }),
      ],
      tapModule(module) {
        module.overrideProvider(Mailer).useValue(mailer);
        module.overrideProvider(MailSender).useValue({ configured: false });
      },
    });
    const db = nas.get(PrismaClient);
    const owner = await nas.create(Mockers.User);
    const member = await nas.create(Mockers.User);
    const existing = await nas.create(Mockers.User);
    const workspace = await nas.create(Mockers.Workspace, {
      name: 'nas.home.lan',
      owner: { id: owner.id },
    });
    await db.workspaceMember.create({
      data: {
        workspaceId: workspace.id,
        userId: member.id,
        role: 'member',
        state: 'active',
        source: 'legacy',
      },
    });

    await nas.login(owner);
    const marker = randomUUID();
    const emails = Array.from(
      { length: 15 },
      (_, index) => `${marker}-${index}@${index % 2 ? 'qq.com' : '163.com'}`
    );
    emails.push(existing.email);
    const { inviteMembers } = await nas.gql({
      query: inviteByEmailsMutation,
      variables: { workspaceId: workspace.id, emails },
    });
    t.is(inviteMembers.filter(invite => invite.inviteId).length, emails.length);
    t.is(mailer.send.callCount, 0);
    const email = emails[0];
    const password = 'initial-password-test';
    const signup = (inviteId: string, address = email) => ({
      inviteId,
      email: address,
      name: 'Invited account',
      password,
    });
    const id = inviteMembers[0].inviteId!;
    const invite = await db.workspaceInvitation.findUniqueOrThrow({
      where: { id },
    });
    t.true(invite.expiresAt! > new Date());

    const memberQuery = `query ($id: String!) {
    workspace(id: $id) {
      members(take: 32) { id inviteId invitationExpiresAt }
    }
  }`;
    const getMembers = async () => {
      const { body } = await nas
        .POST('/graphql')
        .send({ query: memberQuery, variables: { id: workspace.id } })
        .expect(200);
      t.falsy(body.errors);
      return body.data.workspace.members as { id: string; inviteId: string }[];
    };
    t.is(
      (await getMembers()).find(row => row.id === invite.inviteeUserId)
        ?.inviteId,
      id
    );
    await nas.login(member);
    t.is(
      (await getMembers()).find(row => row.id === invite.inviteeUserId)
        ?.inviteId,
      ''
    );
    await nas.login(owner);
    const revokedId = inviteMembers[1].inviteId!;
    const revokedInvite = await db.workspaceInvitation.findUniqueOrThrow({
      where: { id: revokedId },
    });
    const { revokeMember } = await nas.gql({
      query: revokeMemberPermissionMutation,
      variables: {
        workspaceId: workspace.id,
        userId: revokedInvite.inviteeUserId!,
      },
    });
    t.true(revokeMember);
    await db.workspaceInvitation.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });
    const expired = await nas.GET(`/api/auth/invite/${id}`).expect(200);
    t.deepEqual(expired.body, { valid: false, expired: true });
    nas.clearAuth();
    await nas
      .POST('/api/auth/sign-up-with-invite')
      .send(signup(id))
      .expect(400);
    t.deepEqual(
      (await nas.GET(`/api/auth/invite/${revokedId}`).expect(200)).body,
      { valid: false }
    );
    await nas
      .POST('/api/auth/sign-up-with-invite')
      .send(signup(revokedId, emails[1]))
      .expect(400);
    await db.workspaceInvitation.update({
      where: { id },
      data: { expiresAt: null },
    });
    t.deepEqual((await nas.GET(`/api/auth/invite/${id}`).expect(200)).body, {
      valid: false,
      expired: true,
    });
    await nas
      .POST('/api/auth/sign-up-with-invite')
      .send(signup(id))
      .expect(400);
    await nas.login(owner);
    const { refreshMemberInvitation: refreshed } = await nas.gql({
      query: refreshMemberInvitationMutation,
      variables: { workspaceId: workspace.id, userId: invite.inviteeUserId! },
    });
    t.not(refreshed.inviteId, id);
    const newId = refreshed.inviteId!;
    const { createInviteLink } = await nas.gql({
      query: createInviteLinkMutation,
      variables: {
        workspaceId: workspace.id,
        expireTime: WorkspaceInviteLinkExpireTime.OneDay,
      },
    });
    const linkId = new URL(createInviteLink.link).pathname.split('/').at(-1)!;

    const otherOwner = await nas.create(Mockers.User);
    const other = await nas.create(Mockers.Workspace, {
      owner: { id: otherOwner.id },
    });
    await nas.login(otherOwner);
    const otherInvitation = await nas.gql({
      query: inviteByEmailsMutation,
      variables: { workspaceId: other.id, emails: [email] },
    });
    const otherId = otherInvitation.inviteMembers[0].inviteId!;
    const { id: docId } = await nas.create(Mockers.DocSnapshot, {
      workspaceId: other.id,
      user: otherOwner,
    });
    await nas.gql({
      query: grantDocUserRolesMutation,
      variables: {
        input: {
          workspaceId: other.id,
          docId,
          userIds: [invite.inviteeUserId!],
          role: DocRole.Reader,
        },
      },
    });
    const canReadOtherDoc = () =>
      nas.get(PermissionService).canDoc({
        workspaceId: other.id,
        docId,
        userId: invite.inviteeUserId!,
        action: 'Doc.Read',
      });
    t.true(await canReadOtherDoc());
    const service = nas.get(WorkspaceService);
    await service.sendInvitationNotification(otherOwner.id, otherId);
    const inbox = {
      userId: invite.inviteeUserId!,
      type: 'Invitation' as const,
    };
    t.is(await db.notification.count({ where: inbox }), 0);
    // A pre-upgrade installation can already have this unread invitation.
    await db.notification.create({
      data: {
        ...inbox,
        level: 'Default',
        body: {
          workspaceId: other.id,
          inviteId: otherId,
          createdByUserId: otherOwner.id,
        },
      },
    });
    const doc = { id: docId, title: 'Document in B', mode: DocMode.page };
    await t.throwsAsync(
      nas.gql({
        query: mentionUserMutation,
        variables: {
          input: { userId: inbox.userId, workspaceId: other.id, doc },
        },
      }),
      { message: `Mentioned user can not access doc ${docId}.` }
    );
    await nas.gql({
      query: createCommentMutation,
      variables: {
        input: {
          workspaceId: other.id,
          docId,
          docMode: doc.mode,
          docTitle: doc.title,
          content: {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Hello' }],
          },
          mentions: [inbox.userId],
        },
      },
    });
    t.is(
      await db.notification.count({
        where: { userId: inbox.userId, type: 'CommentMention' },
      }),
      0
    );
    // Simulate stored rows from before registration was checked on write.
    const mention = {
      userId: inbox.userId,
      type: 'Mention' as const,
      level: 'Default' as const,
      body: { doc, createdByUserId: otherOwner.id },
    };
    await db.notification.createMany({
      data: [
        { ...mention, body: { ...mention.body, workspaceId: other.id } },
        { ...mention, read: true },
      ],
    });
    const retained = await db.notification.create({
      data: {
        ...mention,
        body: {
          createdByUserId: owner.id,
          workspaceId: workspace.id,
          doc: { id: randomUUID(), title: 'Document in A', mode: DocMode.page },
        },
      },
    });
    nas.clearAuth();
    t.deepEqual((await nas.GET(`/api/auth/invite/${id}`).expect(200)).body, {
      valid: false,
    });
    await nas
      .POST('/api/auth/sign-up-with-invite')
      .send(signup(id))
      .expect(400);
    const preflight = (await nas.GET(`/api/auth/invite/${newId}`).expect(200))
      .body;
    t.like(preflight, {
      valid: true,
      kind: 'email',
      email,
      workspaceName: 'nas.home.lan',
    });
    const joinResponse = await nas
      .POST('/api/auth/sign-up-with-invite')
      .send(signup(newId))
      .expect(200);
    t.is(joinResponse.body.status, 'accepted');
    t.is(joinResponse.body.user.id, invite.inviteeUserId);
    t.false(await canReadOtherDoc());
    await nas.GET(`/api/workspaces/${other.id}/docs/${docId}`).expect(403);
    t.false(joinResponse.body.user.emailVerified);
    t.is(
      await db.docGrant.count({
        where: {
          workspaceId: other.id,
          docId,
          principalType: 'user',
          principalId: invite.inviteeUserId!,
        },
      }),
      0
    );
    const { currentUser } = await nas.gql({
      query: listNotificationsQuery,
      variables: { pagination: { first: 10 } },
    });
    t.is(currentUser?.notifications.totalCount, 1);
    t.deepEqual(
      currentUser?.notifications.edges.map(edge => edge.node.id),
      [retained.id]
    );
    t.is(await db.notification.count({ where: { userId: inbox.userId } }), 1);
    t.is(await db.notification.count({ where: inbox }), 0);
    t.is(
      (
        await db.workspaceInvitation.findUniqueOrThrow({
          where: { id: otherId },
        })
      ).status,
      'revoked'
    );
    await t.throwsAsync(
      nas.gql({
        query: acceptInviteByInviteIdMutation,
        variables: { workspaceId: other.id, inviteId: otherId },
      }),
      { message: 'Invalid invitation provided.' }
    );
    await t.throwsAsync(
      nas.gql({ query: getWorkspaceQuery, variables: { id: other.id } }),
      { message: `You do not have permission to access Space ${other.id}.` }
    );
    t.falsy(
      await nas.models.workspaceUser.getActive(other.id, invite.inviteeUserId!)
    );
    t.deepEqual((await nas.GET(`/api/auth/invite/${newId}`).expect(200)).body, {
      valid: false,
    });
    t.true(
      (await nas.POST('/api/auth/sign-up-with-invite').send(signup(newId)))
        .status >= 400
    );
    const oldCookies = parseCookies(joinResponse);
    const newPassword = 'changed-password-test';
    t.true(
      (
        await nas
          .POST('/api/auth/change-password')
          .send({ currentPassword: 'incorrect', newPassword })
      ).status >= 400
    );
    const changed = await nas
      .POST('/api/auth/change-password')
      .send({ currentPassword: password, newPassword })
      .expect(200);
    t.true(changed.body.ok);
    t.not(parseCookies(changed).affine_session, oldCookies.affine_session);
    const oldSession = await supertest(nas.getHttpServer())
      .get('/api/auth/session')
      .set('Cookie', [
        `affine_session=${oldCookies.affine_session}`,
        `affine_user_id=${oldCookies.affine_user_id}`,
      ])
      .expect(200);
    t.falsy(oldSession.body.user);
    nas.clearAuth();
    t.true(
      (await nas.POST('/api/auth/sign-in').send({ email, password })).status >=
        400
    );
    await nas
      .POST('/api/auth/sign-in')
      .send({ email, password: newPassword })
      .expect(200);

    nas.clearAuth();
    t.true(
      (
        await nas
          .POST('/api/auth/sign-up-with-invite')
          .send(signup('unknown-invitation'))
      ).status >= 400
    );
    const generic = await nas
      .POST('/api/auth/sign-up-with-invite')
      .send(signup(linkId, `${marker}@example.com`))
      .expect(200);
    t.is(generic.body.status, 'under_review');
    t.false(generic.body.user.emailVerified);
    t.is(
      (await nas.models.workspaceUser.get(workspace.id, generic.body.user.id))
        ?.status,
      'UnderReview'
    );
    await nas.login(owner);
    const approved = await nas.gql({
      query: approveWorkspaceTeamMemberMutation,
      variables: { workspaceId: workspace.id, userId: generic.body.user.id },
    });
    t.true(approved.approveMember);
    t.truthy(
      await nas.models.workspaceUser.getActive(
        workspace.id,
        generic.body.user.id
      )
    );
    // Revoke after the controller resolved the link, before the native signup commits.
    const lookup = service.getInviteLinkById.bind(service);
    const revokeAfterLookup = Sinon.stub(
      service,
      'getInviteLinkById'
    ).callsFake(async id => {
      const cached = await lookup(id);
      t.truthy(cached);
      const revoked = await nas.gql({
        query: revokeInviteLinkMutation,
        variables: { workspaceId: workspace.id },
      });
      t.true(revoked.revokeInviteLink);
      return cached;
    });
    const lateEmail = `late-${marker}@example.com`;
    try {
      await nas
        .POST('/api/auth/sign-up-with-invite')
        .send(signup(linkId, lateEmail))
        .expect(400);
      t.is(await db.user.count({ where: { email: lateEmail } }), 0);
    } finally {
      revokeAfterLookup.restore();
    }
    const lateMember = await nas.create(Mockers.User);
    for (const user of [lateMember, existing]) {
      await nas.login(owner);
      const fresh = await nas.gql({
        query: createInviteLinkMutation,
        variables: {
          workspaceId: workspace.id,
          expireTime: WorkspaceInviteLinkExpireTime.OneDay,
        },
      });
      const freshId = new URL(fresh.createInviteLink.link).pathname
        .split('/')
        .at(-1)!;
      // Revoke between the resolver lookup and native admission, on the same row lock as the mutation.
      const inFlight = Sinon.stub(service, 'getInviteLinkById').callsFake(
        async id => {
          const resolved = await lookup(id);
          t.is(resolved?.keyPrefix, 'nas-invites:');
          t.true(await service.revokeInviteLink(workspace.id));
          return resolved;
        }
      );
      try {
        await nas.login(user);
        await t.throwsAsync(
          nas.gql({
            query: acceptInviteByInviteIdMutation,
            variables: { workspaceId: workspace.id, inviteId: freshId },
          }),
          { message: 'Invalid invitation provided.' }
        );
      } finally {
        inFlight.restore();
      }
    }
    t.falsy(await nas.models.workspaceUser.get(workspace.id, lateMember.id));
    t.is(
      (await nas.models.workspaceUser.get(workspace.id, existing.id))?.status,
      'Pending'
    );
    nas.clearAuth();
    t.deepEqual(
      (await nas.GET(`/api/auth/invite/${linkId}`).expect(200)).body,
      { valid: false }
    );
    const existingInviteId = inviteMembers.at(-1)?.inviteId;
    if (!existingInviteId)
      throw new Error('Expected an invitation for the existing user');
    await db.workspaceInvitation.update({
      where: { id: existingInviteId },
      data: { expiresAt: null },
    });
    t.like(
      (await nas.GET(`/api/auth/invite/${existingInviteId}`).expect(200)).body,
      {
        valid: true,
        registeredWithPassword: true,
        requiresExistingAccount: true,
      }
    );
    await nas.login(existing);
    const accepted = await nas.gql({
      query: acceptInviteByInviteIdMutation,
      variables: { workspaceId: workspace.id, inviteId: existingInviteId },
    });
    t.true(accepted.acceptInviteById);
  }
);
