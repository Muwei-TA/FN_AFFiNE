// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const { auth, authToken, serverToken } = vi.hoisted(() => ({
  auth: {
    preflightInvite: vi.fn(),
    signInPassword: vi.fn(),
    signUpWithInvite: vi.fn(),
  },
  authToken: class {},
  serverToken: class {},
}));
vi.mock('@affine/core/modules/cloud', () => ({
  AuthService: authToken,
  ServerService: serverToken,
}));
vi.mock('@toeverything/infra', () => ({
  useService: (token: unknown) =>
    token === authToken
      ? auth
      : {
          server: {
            credentialsRequirement$: {
              map: () => ({ minLength: 8, maxLength: 32 }),
            },
          },
        },
  useLiveData: (value: unknown) => value,
}));
vi.mock('@affine/component', () => ({
  Button: ({
    loading: _loading,
    block: _block,
    variant: _variant,
    ...props
  }: ComponentProps<'button'> & {
    loading?: boolean;
    block?: boolean;
    variant?: string;
  }) => <button {...props} />,
}));
vi.mock('@affine/component/auth-components', () => ({
  AuthHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  AuthContainer: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AuthContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AuthInput: ({
    label,
    onChange,
    ...props
  }: Omit<ComponentProps<'input'>, 'onChange'> & {
    label: string;
    onChange: (value: string) => void;
  }) => (
    <label>
      {label}
      <input {...props} onChange={event => onChange(event.target.value)} />
    </label>
  ),
}));
vi.mock('@affine/i18n', () => ({
  useI18n: () => new Proxy({}, { get: (_target, name) => () => String(name) }),
}));

import { CurrentPasswordForm } from '../../dialogs/change-password/current-password-form';
import { InviteAuthForm } from './invite-auth-form';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('locks the invited email and submits password registration', async () => {
  auth.preflightInvite.mockResolvedValue({
    valid: true,
    kind: 'email',
    workspaceName: 'NAS',
    email: 'invited@example.com',
    requiresExistingAccount: false,
    registeredWithPassword: false,
  });
  render(<InviteAuthForm inviteId="invite" />);
  const email = await screen.findByLabelText<HTMLInputElement>(
    'com.affine.settings.email'
  );
  expect(email.readOnly).toBe(true);
  expect(email.value).toBe('invited@example.com');
  fireEvent.change(screen.getByLabelText('com.affine.settings.profile.name'), {
    target: { value: 'Invitee' },
  });
  fireEvent.change(screen.getByLabelText('com.affine.settings.password'), {
    target: { value: 'example-password' },
  });
  fireEvent.change(screen.getByLabelText('com.affine.nas.password.confirm'), {
    target: { value: 'example-password' },
  });
  fireEvent.submit(email.form!);
  await waitFor(() =>
    expect(auth.signUpWithInvite).toHaveBeenCalledWith({
      inviteId: 'invite',
      email: 'invited@example.com',
      name: 'Invitee',
      password: 'example-password',
    })
  );
});

test('shows an expired invitation without registration controls', async () => {
  auth.preflightInvite.mockResolvedValue({ valid: false, expired: true });
  render(<InviteAuthForm inviteId="expired" />);
  expect((await screen.findByRole('alert')).textContent).toContain(
    'com.affine.nas.invite.expired'
  );
  expect(screen.queryByLabelText('com.affine.settings.email')).toBeNull();
});

test('switches a generic invitation to password sign-in', async () => {
  auth.preflightInvite.mockResolvedValue({
    valid: true,
    kind: 'link',
    workspaceName: 'NAS',
  });
  render(<InviteAuthForm inviteId="invite" />);
  fireEvent.click(
    await screen.findByText('com.affine.nas.invite.existing-account')
  );
  const email = screen.getByLabelText<HTMLInputElement>(
    'com.affine.settings.email'
  );
  expect(email.readOnly).toBe(false);
  fireEvent.change(email, { target: { value: 'member@example.com' } });
  fireEvent.change(screen.getByLabelText('com.affine.settings.password'), {
    target: { value: 'existing-password' },
  });
  fireEvent.submit(email.form!);
  await waitFor(() =>
    expect(auth.signInPassword).toHaveBeenCalledWith({
      email: 'member@example.com',
      password: 'existing-password',
    })
  );
});

test('direct password change requires matching confirmation and submits both passwords', async () => {
  const onChangePassword = vi.fn().mockResolvedValue(undefined);
  render(
    <CurrentPasswordForm
      limits={{ minLength: 8, maxLength: 32 }}
      onChangePassword={onChangePassword}
    />
  );
  const current = screen.getByLabelText<HTMLInputElement>(
    'com.affine.nas.password.current'
  );
  const next = screen.getByLabelText('com.affine.nas.password.new');
  const confirm = screen.getByLabelText('com.affine.nas.password.confirm');
  fireEvent.change(current, { target: { value: 'current-password' } });
  fireEvent.change(next, { target: { value: 'new-password' } });
  fireEvent.change(confirm, { target: { value: 'different-confirmation' } });
  fireEvent.submit(current.form!);
  expect(screen.getByRole('alert').textContent).toContain(
    'com.affine.nas.password.mismatch'
  );
  expect(onChangePassword).not.toHaveBeenCalled();
  fireEvent.change(confirm, { target: { value: 'new-password' } });
  fireEvent.submit(current.form!);
  await waitFor(() =>
    expect(onChangePassword).toHaveBeenCalledWith(
      'current-password',
      'new-password'
    )
  );
});
