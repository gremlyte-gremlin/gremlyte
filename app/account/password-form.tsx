'use client';

import { useRef, useState, type SubmitEventHandler } from 'react';
import { Btn, ErrorNote, FormStack } from '@/components/tui';
import { PasswordField } from '@/components/user-fields';

const mismatch = 'Passwords do not match. Enter the same new password twice.';

export function PasswordChangeForm({ error, field }: { error?: string; field?: string }) {
  const [confirmError, setConfirmError] = useState(field === 'confirm' ? error : undefined);
  const confirm = useRef<HTMLInputElement>(null);
  const submit: SubmitEventHandler<HTMLFormElement> = e => {
    const data = new FormData(e.currentTarget);
    if (data.get('password') === data.get('confirm')) return;
    e.preventDefault();
    setConfirmError(mismatch);
    confirm.current?.focus();
  };
  const clearMismatch = () => setConfirmError(undefined);
  return <FormStack action="/api/account/password" onSubmit={submit}>
    <PasswordField name="current" label="Current password" current error={field === 'current' ? error : undefined} />
    <PasswordField label="New password" error={field === 'password' ? error : undefined} onChange={clearMismatch} />
    <PasswordField ref={confirm} name="confirm" label="Confirm new password" error={confirmError} onChange={clearMismatch} />
    {error && !['current', 'password', 'confirm'].includes(field ?? '') && <ErrorNote>{error}</ErrorNote>}
    <Btn type="submit" tone="accent">Change password and sign out</Btn>
  </FormStack>;
}
