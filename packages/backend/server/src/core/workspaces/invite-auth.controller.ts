import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import {
  Config,
  EmailAlreadyUsed,
  EventBus,
  getClientVersionFromRequest,
  InvalidInvitation,
  InvitationAccountMismatch,
  NoMoreSeat,
  SignUpForbidden,
  Throttle,
} from '../../base';
import { Models } from '../../models';
import {
  AuthInviteIdSchema,
  AuthService,
  InviteSignupBodySchema,
  Public,
  SessionIssuer,
} from '../auth';
import type { NativeLoginResult } from '../auth/session-issuer';
import {
  backendRuntimeErrorCode,
  BackendRuntimeProvider,
} from '../backend-runtime';
import { validators } from '../utils/validators';
import { WorkspaceService } from './service';

type SignupInvitation =
  | {
      kind: 'email';
      workspaceId: string;
      inviteId: string;
      email: string;
      inviterUserId: string | null;
      registeredWithPassword: boolean;
      requiresExistingAccount: boolean;
    }
  | {
      kind: 'link';
      keyPrefix: string;
      inviteId: string;
      workspaceId: string;
      inviterUserId: string;
    };

type InvitationLookup =
  | { valid: false; expired?: boolean }
  | { valid: true; invitation: SignupInvitation };

@Throttle('strict')
@Controller('/api/auth')
export class WorkspaceInviteAuthController {
  private readonly logger = new Logger(WorkspaceInviteAuthController.name);

  constructor(
    private readonly config: Config,
    private readonly event: EventBus,
    private readonly models: Models,
    private readonly workspace: WorkspaceService,
    private readonly auth: AuthService,
    private readonly issuer: SessionIssuer,
    private readonly runtime: BackendRuntimeProvider
  ) {}

  @Public()
  @Get('/invite/:inviteId')
  @Header('Cache-Control', 'no-store')
  async preflight(@Param('inviteId') inviteId: string) {
    const found = await this.lookup(inviteId);
    if (!found.valid) return found;
    const invitation = found.invitation;
    const workspace = await this.workspace.getWorkspaceInfo(
      invitation.workspaceId
    );
    return {
      valid: true,
      workspaceName: workspace.name,
      kind: invitation.kind,
      ...(invitation.kind === 'email'
        ? {
            email: invitation.email,
            registeredWithPassword: invitation.registeredWithPassword,
            requiresExistingAccount: invitation.requiresExistingAccount,
          }
        : {}),
    };
  }

  @Public()
  @Post('/sign-up-with-invite')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async signUpWithInvite(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown
  ) {
    if (!env.selfhosted) throw new SignUpForbidden();
    const {
      inviteId,
      name,
      password,
      email: rawEmail,
    } = InviteSignupBodySchema.parse(body);
    const email = rawEmail.trim().toLowerCase();
    validators.assertValidEmail(email);
    validators.assertValidPassword(
      password,
      this.config.auth.passwordRequirements
    );
    await this.auth.canSignIn(email, req);

    const found = await this.lookup(inviteId);
    if (!found.valid) throw new InvalidInvitation();
    const { invitation } = found;
    const { workspaceId } = invitation;
    if (invitation.kind === 'email') {
      if (email !== invitation.email) throw new InvitationAccountMismatch();
      if (invitation.requiresExistingAccount) throw new EmailAlreadyUsed();
    }

    let result: NativeLoginResult & { invitationId: string };
    try {
      result = await this.runtime.executeAuthSessionCommandV1({
        action: 'complete_invite_password_signup',
        email,
        name,
        password,
        invitation,
        issue: {
          type: 'cookie',
          clientVersion: getClientVersionFromRequest(req) ?? undefined,
        },
      });
    } catch (error) {
      switch (backendRuntimeErrorCode(error)) {
        case 'workspace_invitation_not_found':
        case 'workspace_invitation_not_activatable':
        case 'workspace_invitation_invalid':
          throw new InvalidInvitation();
        case 'email_already_used':
          throw new EmailAlreadyUsed();
        case 'seat_limit':
          throw new NoMoreSeat({ spaceId: workspaceId });
      }
      throw error;
    }

    this.issuer.apply(res, result);
    this.event.emit('workspace.members.updated', { workspaceId });
    void this.notify(invitation, result.invitationId).catch(error => {
      this.logger.warn('Could not send invitation signup notification', error);
    });
    return {
      user: result.user,
      workspaceId,
      status: invitation.kind === 'email' ? 'accepted' : 'under_review',
    };
  }

  private async lookup(inviteId: string): Promise<InvitationLookup> {
    if (!env.selfhosted || !AuthInviteIdSchema.safeParse(inviteId).success) {
      return { valid: false };
    }

    const emailInvite =
      await this.models.workspaceUser.getEmailInvitation(inviteId);
    if (emailInvite) {
      const {
        inviteeUser,
        normalizedEmail,
        expiresAt,
        status,
        workspaceId,
        inviterUserId,
      } = emailInvite;
      if (
        status === 'expired' ||
        (status === 'pending' &&
          (expiresAt ? expiresAt <= new Date() : !inviteeUser?.registered))
      ) {
        return { valid: false, expired: true };
      }
      if (
        status !== 'pending' ||
        !normalizedEmail ||
        inviteeUser?.disabled ||
        (inviteeUser && inviteeUser.email.toLowerCase() !== normalizedEmail)
      ) {
        return { valid: false };
      }
      return {
        valid: true,
        invitation: {
          kind: 'email',
          inviteId,
          workspaceId,
          email: normalizedEmail,
          inviterUserId,
          registeredWithPassword: Boolean(inviteeUser?.password),
          requiresExistingAccount: Boolean(
            inviteeUser?.registered || inviteeUser?.password
          ),
        },
      };
    }

    const link = await this.workspace.getInviteLinkById(inviteId);
    if (!link || !(await this.models.workspace.get(link.workspaceId))) {
      return { valid: false };
    }
    return { valid: true, invitation: { ...link, inviteId, kind: 'link' } };
  }

  private async notify(invitation: SignupInvitation, invitationId: string) {
    if (invitation.kind === 'email') {
      const inviterId =
        invitation.inviterUserId ??
        (await this.models.workspaceUser.getOwner(invitation.workspaceId)).id;
      await this.workspace.sendInvitationAcceptedNotification(
        inviterId,
        invitationId
      );
    } else {
      await this.workspace.sendReviewRequestNotification(invitationId);
    }
  }
}
