import { Button } from '@affine/component';
import {
  AuthContainer,
  AuthContent,
  AuthHeader,
  AuthInput,
} from '@affine/component/auth-components';
import { AuthService, ServerService } from '@affine/core/modules/cloud';
import { UserFriendlyError } from '@affine/error';
import { useI18n } from '@affine/i18n';
import { useLiveData, useService } from '@toeverything/infra';
import { type FormEvent, useEffect, useState } from 'react';

import type { InviteSignupPreflight } from '../../../modules/cloud/services/auth';

export function InviteAuthForm({ inviteId }: { inviteId: string }) {
  const t = useI18n();
  const auth = useService(AuthService);
  const { server } = useService(ServerService);
  const limits = useLiveData(
    server.credentialsRequirement$.map(value => value?.password)
  );
  const [invite, setInvite] = useState<InviteSignupPreflight>();
  const [login, setLogin] = useState(false);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    auth
      .preflightInvite(inviteId, controller.signal)
      .then(value => {
        setInvite(value);
        if (value.valid && value.kind === 'email') {
          setEmail(value.email);
          setLogin(value.requiresExistingAccount);
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setFailure(UserFriendlyError.fromAny(error).message);
        }
      });
    return () => controller.abort();
  }, [auth, inviteId]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    if (!login && password !== confirm) {
      setFailure(t['com.affine.nas.password.mismatch']());
      return;
    }
    setPending(true);
    setFailure('');
    try {
      if (login) {
        await auth.signInPassword({ email: email.trim(), password });
      } else {
        await auth.signUpWithInvite({
          inviteId,
          email: email.trim(),
          name: name.trim(),
          password,
        });
      }
    } catch (error) {
      const friendly = UserFriendlyError.fromAny(error);
      setFailure(friendly.message);
      if (friendly.is('INVALID_INVITATION')) setInvite({ valid: false });
    } finally {
      setPending(false);
    }
  };

  const existingPasswordless =
    invite?.valid &&
    invite.kind === 'email' &&
    invite.requiresExistingAccount &&
    !invite.registeredWithPassword;

  return (
    <main
      style={{
        width: '100%',
        maxWidth: 460,
        boxSizing: 'border-box',
        padding: 'clamp(16px, 6vw, 40px)',
        margin: '0 auto',
        maxHeight: '100dvh',
        overflowY: 'auto',
      }}
    >
      <AuthContainer>
        <AuthHeader
          title={
            invite?.valid
              ? t['com.affine.nas.invite.join']({
                  workspace: invite.workspaceName,
                })
              : t['com.affine.nas.invite.title']()
          }
          subTitle={login ? t['Sign in']() : undefined}
        />
        <AuthContent>
          {!invite && !failure && (
            <p role="status">{t['com.affine.nas.invite.loading']()}</p>
          )}
          {invite && !invite.valid && (
            <p role="alert">
              {invite.expired
                ? t['com.affine.nas.invite.expired']()
                : t['com.affine.nas.invite.invalid']()}
            </p>
          )}
          {existingPasswordless && (
            <p>{t['com.affine.nas.password.ask-admin']()}</p>
          )}
          {invite?.valid && !existingPasswordless && (
            <form onSubmit={event => void submit(event)}>
              <AuthInput
                aria-label={t['com.affine.settings.email']()}
                label={t['com.affine.settings.email']()}
                type="email"
                name="email"
                autoComplete="username"
                value={email}
                readOnly={invite.kind === 'email'}
                onChange={setEmail}
                required
              />
              {!login && (
                <AuthInput
                  aria-label={t['com.affine.settings.profile.name']()}
                  label={t['com.affine.settings.profile.name']()}
                  name="name"
                  autoComplete="name"
                  value={name}
                  onChange={setName}
                  maxLength={200}
                  required
                />
              )}
              <AuthInput
                aria-label={t['com.affine.settings.password']()}
                label={t['com.affine.settings.password']()}
                type="password"
                name="password"
                autoComplete={login ? 'current-password' : 'new-password'}
                value={password}
                onChange={setPassword}
                minLength={login ? undefined : (limits?.minLength ?? 8)}
                maxLength={login ? undefined : (limits?.maxLength ?? 32)}
                required
              />
              {!login && (
                <AuthInput
                  aria-label={t['com.affine.nas.password.confirm']()}
                  label={t['com.affine.nas.password.confirm']()}
                  type="password"
                  name="password-confirmation"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={setConfirm}
                  required
                />
              )}
              <Button
                variant="primary"
                block
                loading={pending}
                disabled={pending}
              >
                {login ? t['Sign in']() : t['com.affine.nas.invite.register']()}
              </Button>
            </form>
          )}
          {invite?.valid &&
            !(invite.kind === 'email' && invite.requiresExistingAccount) && (
              <Button
                variant="plain"
                disabled={pending}
                onClick={() => {
                  setLogin(!login);
                  setPassword('');
                  setConfirm('');
                  setFailure('');
                }}
              >
                {login
                  ? t['com.affine.nas.invite.register']()
                  : t['com.affine.nas.invite.existing-account']()}
              </Button>
            )}
          {failure && <p role="alert">{failure}</p>}
        </AuthContent>
      </AuthContainer>
    </main>
  );
}
