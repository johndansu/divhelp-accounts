import { PASSWORD_MIN_LENGTH } from '@divhelp/shared';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, NoConnection } from '../session/api.js';
import { useSession } from '../session/session.js';
import { Button, EmptyState, Input, useMessages } from '../ui/index.js';
import { BackLink } from '../ui/BackLink.js';

/** From the name menu (docs/04 Navigation). Changing it signs out every other device (docs/02). */
export function ChangePasswordPage() {
  const { me } = useSession();
  const { notify } = useMessages();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<{ current?: string; next?: string; again?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (me === null) {
    return (
      <div className="page">
        <EmptyState title="Change password">
          Changing your password needs the internet and an online sign-in. Connect, sign in with
          your password, then try again.
        </EmptyState>
      </div>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: typeof errors = {};
    if (current === '') found.current = 'Enter your current password.';
    if (next.length < PASSWORD_MIN_LENGTH)
      found.next = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
    if (again !== next) found.again = 'The two new passwords are different.';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setFailure(null);
    try {
      await api('/auth/password', { currentPassword: current, newPassword: next });
      notify('Password changed. You are still signed in here; other devices were signed out.', {
        follow: true,
      });
      void navigate(-1);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setErrors({ current: error.message });
      else if (error instanceof NoConnection)
        setFailure('No internet connection. Try again when the connection is back.');
      else setFailure(error instanceof Error ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <BackLink to="/" label="Home" followHistory />
          <h1>Change password</h1>
          <p>Any phrase you will remember works. Other devices you use will be signed out.</p>
        </div>
      </div>
      <form className="panel stack" onSubmit={(event) => void submit(event)} noValidate>
        <Input
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={current}
          error={errors.current}
          onChange={(event) => setCurrent(event.target.value)}
          autoFocus
        />
        <Input
          label="New password"
          type="password"
          autoComplete="new-password"
          help={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          value={next}
          error={errors.next}
          onChange={(event) => setNext(event.target.value)}
        />
        <Input
          label="New password again"
          type="password"
          autoComplete="new-password"
          value={again}
          error={errors.again}
          onChange={(event) => setAgain(event.target.value)}
        />
        {failure && (
          <p className="field__error" role="alert">
            {failure}
          </p>
        )}
        <div className="row">
          <Button type="submit" variant="primary" busy={busy} busyLabel="Changing password…">
            Change password
          </Button>
          <Button variant="quiet" onClick={() => void navigate(-1)}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
