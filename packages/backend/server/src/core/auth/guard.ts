import type {
  CanActivate,
  ExecutionContext,
  FactoryProvider,
  OnModuleInit,
} from '@nestjs/common';
import { Injectable, SetMetadata } from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import semver from 'semver';
import { Socket } from 'socket.io';

import {
  AuthenticationRequired,
  checkCanaryDateClientVersion,
  Config,
  EventBus,
  getClientVersionFromRequest,
  getRequestResponseFromContext,
  parseCookies,
  UnsupportedClientVersion,
} from '../../base';
import { WEBSOCKET_OPTIONS } from '../../base/websocket';
import { AccessTokenService, SessionAccessTokenError } from './access-token';
import { AuthSessionService } from './auth-session';
import { extractTokenFromHeader } from './input';
import { AuthService } from './service';
import { AuthSessionPrincipal, Session } from './session';
import { AuthSessionHttpError } from './session-exchange';
import { isLikelyJwt } from './token';

const PUBLIC_ENTRYPOINT_SYMBOL = Symbol('public');

type AuthenticatedRequestSession =
  | { type: 'jwt'; session: Session }
  | { type: 'cookie_session'; session: Session };

@Injectable()
export class AuthGuard implements CanActivate, OnModuleInit {
  private auth!: AuthService;
  private accessTokens!: AccessTokenService;
  private authSessions!: AuthSessionService;
  private readonly cachedVersionRange = new Map<string, semver.Range | null>();
  private static readonly HARD_REQUIRED_VERSION = '>=0.25.0';
  private static readonly CANARY_REQUIRED_VERSION = 'canary (within 2 months)';

  constructor(
    private readonly config: Config,
    private readonly ref: ModuleRef,
    private readonly reflector: Reflector
  ) {}

  onModuleInit() {
    this.auth = this.ref.get(AuthService, { strict: false });
    this.accessTokens = this.ref.get(AccessTokenService, { strict: false });
    this.authSessions = this.ref.get(AuthSessionService, { strict: false });
  }

  async canActivate(context: ExecutionContext) {
    const { req, res } = getRequestResponseFromContext(context);
    const clazz = context.getClass();
    const handler = context.getHandler();
    // api is public
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      PUBLIC_ENTRYPOINT_SYMBOL,
      [clazz, handler]
    );

    const authedUser = await this.signIn(req, res, isPublic);

    if (isPublic) {
      return true;
    }

    if (!authedUser) {
      throw new AuthenticationRequired();
    }

    return true;
  }

  async signIn(
    req: Request,
    res?: Response,
    isPublic = false
  ): Promise<Session | null> {
    const result = await this.resolveRequestSession(req, res, isPublic);
    return result?.session ?? null;
  }

  private async resolveRequestSession(
    req: Request,
    res?: Response,
    isPublic = false
  ): Promise<AuthenticatedRequestSession | null> {
    const bearer = req.headers.authorization
      ? extractTokenFromHeader(req.headers.authorization)
      : undefined;
    if (bearer && isLikelyJwt(bearer)) {
      try {
        const session = await this.signInWithJwt(req, bearer, res, isPublic);
        return session ? { type: 'jwt', session } : null;
      } catch (err) {
        if (err instanceof SessionAccessTokenError) {
          throw new AuthSessionHttpError(err.code);
        }
        throw err;
      }
    }

    const session = await this.signInWithCookie(req, res, isPublic);
    return session ? { type: 'cookie_session', session } : null;
  }

  async signInWithJwt(
    req: Request,
    token: string,
    res?: Response,
    isPublic = false
  ): Promise<Session | null> {
    if (req.session && req.authType === 'jwt') return req.session;
    const session = await this.accessTokens.verify(token);
    const versionAllowed = await this.checkUserSessionClientVersion(
      req,
      session,
      res,
      isPublic
    );
    if (!versionAllowed) return null;
    req.session = session;
    req.authType = 'jwt';
    return req.session;
  }

  async signInWithCookie(
    req: Request,
    res?: Response,
    isPublic = false
  ): Promise<Session | null> {
    if (req.session) return req.session;

    // TODO(@forehalo): a cache for user session
    const userSession = await this.auth.getUserSessionFromRequest(req, res);

    if (userSession) {
      const headerClientVersion = getClientVersionFromRequest(req);
      req.session = { ...userSession.session, user: userSession.user };

      const versionAllowed = await this.checkUserSessionClientVersion(
        req,
        req.session,
        res,
        isPublic
      );
      if (!versionAllowed) {
        req.session = undefined;
        return null;
      }

      if (res) {
        await this.auth.refreshUserSessionIfNeeded(
          res,
          userSession.session,
          undefined,
          headerClientVersion
        );
      }

      req.authType = 'session';

      return req.session;
    }

    return null;
  }

  private async checkUserSessionClientVersion(
    req: Request,
    session: Session,
    res?: Response,
    isPublic = false
  ) {
    if (!this.config.client.versionControl.enabled) {
      return true;
    }

    const headerClientVersion = getClientVersionFromRequest(req);
    const clientVersion =
      headerClientVersion ??
      session.refreshClientVersion ??
      session.signInClientVersion;

    const versionCheckResult = this.checkClientVersion(clientVersion);
    if (versionCheckResult.ok) {
      return true;
    }

    const authSessionId = (session as Partial<AuthSessionPrincipal>)
      .authSessionId;
    if (authSessionId) {
      await this.authSessions.revoke(
        authSessionId,
        'unsupported_client_version',
        session.user.id
      );
    } else {
      await this.auth.signOut(session.sessionId);
    }
    if (res && !authSessionId) {
      await this.auth.refreshCookies(res, session.sessionId);
    }

    if (isPublic && !authSessionId) {
      return false;
    }

    throw new UnsupportedClientVersion({
      clientVersion: clientVersion ?? 'unset_or_invalid',
      requiredVersion: versionCheckResult.requiredVersion,
    });
  }

  private getVersionRange(versionRange: string): semver.Range | null {
    if (this.cachedVersionRange.has(versionRange)) {
      // oxlint-disable-next-line typescript/no-non-null-assertion
      return this.cachedVersionRange.get(versionRange)!;
    }

    let range: semver.Range | null = null;
    try {
      range = new semver.Range(versionRange, { loose: false });
      if (!semver.validRange(range)) {
        range = null;
      }
    } catch {
      range = null;
    }

    this.cachedVersionRange.set(versionRange, range);
    return range;
  }

  private checkClientVersion(
    clientVersion?: string | null
  ): { ok: true } | { ok: false; requiredVersion: string } {
    const requiredVersion = this.config.client.versionControl.requiredVersion;

    if (clientVersion && env.namespaces.canary) {
      const canaryCheck = checkCanaryDateClientVersion(clientVersion);
      if (canaryCheck.matched) {
        return canaryCheck.allowed
          ? { ok: true }
          : { ok: false, requiredVersion: AuthGuard.CANARY_REQUIRED_VERSION };
      }
    }

    const configRange = this.getVersionRange(requiredVersion);
    if (
      configRange &&
      (!clientVersion ||
        !semver.satisfies(clientVersion, configRange, {
          includePrerelease: true,
        }))
    ) {
      return { ok: false, requiredVersion };
    }

    const hardRange = this.getVersionRange(AuthGuard.HARD_REQUIRED_VERSION);
    if (!hardRange) {
      return { ok: true };
    }

    if (
      !clientVersion ||
      !semver.satisfies(clientVersion, hardRange, {
        includePrerelease: true,
      })
    ) {
      return { ok: false, requiredVersion: AuthGuard.HARD_REQUIRED_VERSION };
    }

    return { ok: true };
  }
}

/**
 * Mark api to be public accessible
 */
export const Public = () => SetMetadata(PUBLIC_ENTRYPOINT_SYMBOL, true);

export const AuthWebsocketOptionsProvider: FactoryProvider = {
  provide: WEBSOCKET_OPTIONS,
  useFactory: (
    config: Config,
    guard: AuthGuard,
    events: EventBus,
    authSessions: AuthSessionService
  ) => {
    const connections = new Map<Socket, Session>();
    let recoveryGeneration = 0;
    const revalidate = async (entries: [Socket, Session][]) => {
      if (!entries.length) return;
      const ids = [...new Set(entries.map(([, session]) => session.id))];
      const active = await authSessions
        .activeSocketSessions(ids)
        .catch(error => {
          for (const [socket] of entries) socket.conn.close(true);
          throw error;
        });
      for (const [socket, session] of entries) {
        const current = active.get(session.id);
        const authId = (session as Partial<AuthSessionPrincipal>).authSessionId;
        if (
          !current ||
          current.authEpoch !== session.authEpoch ||
          (authId && authId !== current.authSessionId)
        ) {
          socket.conn.close(true);
        }
      }
    };
    events.on('eventbus.subscription.ready', async () => {
      recoveryGeneration++;
      await revalidate([...connections]);
    });
    const handshakes = new Set<Set<string>>();
    events.on('auth.password.changed', ({ userId }) => {
      for (const revoked of handshakes) revoked.add(userId);
      for (const [socket, session] of connections) {
        if (session.user.id !== userId) continue;
        // Closing the transport allows a client with fresh cookies to reconnect.
        socket.conn.close(true);
      }
    });
    return {
      ...config.websocket,
      canActivate: async (socket: Socket) => {
        const upgradeReq = socket.client.request as Request;
        const handshake = socket.handshake;

        // compatibility with websocket request
        parseCookies(upgradeReq);

        if (handshake.auth.tokenType === 'jwt') {
          upgradeReq.headers.authorization = `Bearer ${handshake.auth.token}`;
        }

        upgradeReq.session = undefined;
        // A rotation may commit between the principal lookup and socket registration.
        const revoked = new Set<string>();
        const generation = recoveryGeneration;
        handshakes.add(revoked);
        const session = await guard.signIn(upgradeReq).catch(() => null);
        handshakes.delete(revoked);
        if (
          !session ||
          revoked.has(session.user.id) ||
          socket.conn.readyState !== 'open'
        )
          return false;
        connections.set(socket, session);
        const remove = () => {
          socket.conn.off('close', remove);
          socket.off('disconnect', remove);
          connections.delete(socket);
        };
        socket.conn.once('close', remove);
        socket.once('disconnect', remove);
        if (generation !== recoveryGeneration)
          await revalidate([[socket, session]]);
        return socket.conn.readyState === 'open';
      },
    };
  },
  inject: [Config, AuthGuard, EventBus, AuthSessionService],
};
