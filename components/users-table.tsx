'use client';

import type { ListedUser } from '@/lib/users';
import { ActionRow, Btn, BtnLink, Facts, Note, StatusGlyph } from '@/components/tui';
import { SettingsConfirm, SettingsForm, SettingsList, useSettingsAction, useSettingsView } from '@/components/settings-detail';
import { PasswordField, RoleField, UsernameField } from '@/components/user-fields';

const USERS = '/api/admin/users';
const created = (user: ListedUser) => user.created_at.slice(0, 10);
const status = (user: ListedUser) => <StatusGlyph status={user.disabled ? 'paused' : 'done'} label={user.disabled ? 'Disabled' : 'Enabled'} />;

export function UsersTable({ rows, actorId }: { rows: ListedUser[]; actorId: string }) {
  const view = useSettingsView('users');
  const mutation = useSettingsAction(view);
  const username = (u: ListedUser) => u.username + (actorId === u.id ? ' (you)' : '');
  return <SettingsList view={view} title="Users" caption="Dashboard users" rows={rows} rowKey={u => u.id}
    name={username} nameHeader="Username" columns={[
      { key: 'role', header: 'Role' },
      { key: 'status', header: 'Status', render: status },
      { key: 'created_at', header: 'Created (UTC)', wideOnly: true, render: created },
    ]}
    addLabel="user" empty="No dashboard users." locked={mutation.busy} message={mutation.message}
    add={<SettingsForm key="add" action={USERS} busy={mutation.busy} cancel={view.href()} label="Add user"
      submit={mutation.submit(result => ({ next: view.href({ row: result.id }), message: 'User added.', refresh: true }))}>
      <UsernameField />
      <RoleField />
      <PasswordField label="Initial password" />
    </SettingsForm>}
    detail={user => {
      const row = user.id;
      const action = USERS + '/' + row;
      const read = view.href({ row });
      const lastAdmin = user.role === 'admin' && !user.disabled
        && !rows.some(other => other.id !== row && other.role === 'admin' && !other.disabled);
      const canDelete = row !== actorId && !lastAdmin;
      const saved = (message: string) => ({ next: read, message, refresh: true });
      if (view.mode === 'role' && !lastAdmin) return <SettingsForm key={row + ':role'} action={action} busy={mutation.busy} cancel={read}
        submit={mutation.submit(() => saved('Role updated.'))}>
        <RoleField value={user.role} />
      </SettingsForm>;
      if (view.mode === 'password') return <SettingsForm key={row + ':password'} action={action} busy={mutation.busy} cancel={read} label="Reset password"
        submit={mutation.submit(() => saved('Password reset.'))}>
        <PasswordField label="New password" />
      </SettingsForm>;
      if (view.mode === 'disable' && !lastAdmin) {
        const enable = user.disabled;
        return <SettingsConfirm key={row + ':disable'} action={action} busy={mutation.busy} cancel={read}
          prompt={enable ? `Enable ${user.username}? They can sign in again.` : `Disable ${user.username}? This signs them out and blocks sign-in.`}
          label={enable ? 'Confirm enable' : 'Confirm disable'}
          submit={mutation.submit(() => saved(enable ? 'User enabled.' : 'User disabled.'), { fields: { disabled: !enable } })}>
          <input type="hidden" name="disabled" value={String(!enable)} />
        </SettingsConfirm>;
      }
      if (view.mode === 'remove' && canDelete) return <SettingsConfirm key={row + ':remove'} action={action} busy={mutation.busy} cancel={read}
        prompt={`Delete ${user.username}? This permanently removes the user and signs them out.`} label="Confirm delete"
        submit={mutation.submit(() => ({ next: view.href(), message: `Deleted ${user.username}.`, refresh: true }), { method: 'DELETE' })}>
        <input type="hidden" name="action" value="delete" />
      </SettingsConfirm>;
      return <>
        <Facts items={[['Username', username(user)], ['Role', user.role], ['Status', status(user)], ['Created (UTC)', created(user)]]} />
        {lastAdmin && <Note>The last enabled admin cannot be demoted, disabled or deleted.</Note>}
        {!mutation.busy && <ActionRow>
          {lastAdmin ? <Btn disabled>Change role</Btn> : <BtnLink href={view.href({ row, mode: 'role' })}>Change role</BtnLink>}
          <BtnLink touch href={view.href({ row, mode: 'password' })}>Reset password</BtnLink>
          {lastAdmin ? <Btn disabled>Disable</Btn> : <BtnLink touch href={view.href({ row, mode: 'disable' })}>{user.disabled ? 'Enable' : 'Disable'}</BtnLink>}
          {row !== actorId && (canDelete ? <BtnLink tone="crit" href={view.href({ row, mode: 'remove' })}>Delete</BtnLink> : <Btn tone="crit" disabled>Delete</Btn>)}
        </ActionRow>}
      </>;
    }} />;
}
