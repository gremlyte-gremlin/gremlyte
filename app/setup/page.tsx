import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Btn, Disclosure, ErrorNote, Field, FormStack, Gremlet, Note, PageHeader, Stack } from '@/components/tui';
import { PasswordField, UsernameField } from '@/components/user-fields';
import { setupRequired } from '@/lib/users';

export const metadata: Metadata = { title: 'Create the first admin' };

export const dynamic = 'force-dynamic';

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string; field?: string }> }) {
  if (!setupRequired()) notFound();
  const { error, field } = await searchParams;
  const fieldError = (name: string) => field === name ? error : undefined;
  return (
    <Stack narrow>
      <PageHeader title="Create the first admin" subtitle="Step 1 of 2 · Create your admin account. Connecting a source comes next and is optional." />
      <Disclosure title="Where to find the setup code">
        <Note>From the directory with your Compose file, run <code>docker compose logs gremlyte</code> and look for the first-run setup message. On a hosted install, ask whoever runs the server for the one-time code. Keep it private.</Note>
      </Disclosure>
      <FormStack action="/api/setup">
        <Field label="Setup code" name="code" placeholder="XXXX-XXXX" autoComplete="off" required maxLength={9}
          help="Four letters or numbers, a hyphen, then four more." error={fieldError('code')} />
        <UsernameField help="2–32 letters, numbers, dots, underscores, or hyphens." error={fieldError('username')} />
        <PasswordField error={fieldError('password')} />
        <PasswordField label="Confirm password" name="confirm" error={fieldError('confirm')} />
        {error && !['code', 'username', 'password', 'confirm'].some(name => fieldError(name)) && <ErrorNote>{error}</ErrorNote>}
        <Btn type="submit" tone="accent">Create admin</Btn>
      </FormStack>
      <Gremlet />
    </Stack>
  );
}
