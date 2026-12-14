import type { ComponentPropsWithRef } from 'react';
import { Field, SelectField } from '@/components/tui';
import { ROLES, type Role } from '@/lib/roles';

export function UsernameField({ help, error }: { help?: string; error?: string } = {}) {
  return <Field label="Username" name="username" autoComplete="username" required help={help} error={error}
    minLength={2} maxLength={32} pattern="[a-zA-Z0-9._\\-]{2,32}" />;
}

export function PasswordField({ label = 'Password', name = 'password', current = false, error, ref, onChange }: {
  label?: string; name?: string; current?: boolean; error?: string;
} & Pick<ComponentPropsWithRef<'input'>, 'ref' | 'onChange'>) {
  return <Field ref={ref} onChange={onChange} label={label} name={name} type="password" autoComplete={current ? 'current-password' : 'new-password'}
    error={error} help={current || name === 'confirm' ? undefined : 'At least 12 characters.'} reveal
    required maxLength={1024} minLength={current ? undefined : 12} />;
}

export function RoleField({ value = 'viewer' }: { value?: Role }) {
  return <SelectField label="Role" name="role" defaultValue={value} options={ROLES.map(role => ({ value: role, label: role }))} />;
}
