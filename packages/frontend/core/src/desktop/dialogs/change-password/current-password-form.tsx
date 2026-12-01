import { Button } from '@affine/component';
import { AuthInput } from '@affine/component/auth-components';
import { useI18n } from '@affine/i18n';
import { type FormEvent, useState } from 'react';

export function CurrentPasswordForm({
  limits,
  onChangePassword,
}: {
  limits: { minLength: number; maxLength: number };
  onChangePassword: (
    currentPassword: string,
    newPassword: string
  ) => Promise<void>;
}) {
  const t = useI18n();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    if (password !== confirm) {
      setError(t['com.affine.nas.password.mismatch']());
      return;
    }
    setPending(true);
    setError('');
    try {
      await onChangePassword(current, password);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={event => void submit(event)}>
      <AuthInput
        aria-label={t['com.affine.nas.password.current']()}
        label={t['com.affine.nas.password.current']()}
        type="password"
        autoComplete="current-password"
        value={current}
        onChange={setCurrent}
        required
      />
      <AuthInput
        aria-label={t['com.affine.nas.password.new']()}
        label={t['com.affine.nas.password.new']()}
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        minLength={limits.minLength}
        maxLength={limits.maxLength}
        required
      />
      <AuthInput
        aria-label={t['com.affine.nas.password.confirm']()}
        label={t['com.affine.nas.password.confirm']()}
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={setConfirm}
        required
      />
      {error && <p role="alert">{error}</p>}
      <Button variant="primary" block loading={pending} disabled={pending}>
        {t['com.affine.settings.password.action.change']()}
      </Button>
    </form>
  );
}
