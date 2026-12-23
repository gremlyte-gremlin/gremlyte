import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Btn, ErrorNote, FormStack, Gremlet, PageHeader, Stack } from '@/components/tui';
import { PasswordField, UsernameField } from '@/components/user-fields';
import { setupRequired } from '@/lib/users';

export const metadata: Metadata = { title: 'Create your admin account' };

export const dynamic = 'force-dynamic';

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string; field?: string }> }) {
  if (!setupRequired()) notFound();
  const { error, field } = await searchParams;
  const fieldError = (name: string) => field === name ? error : undefined;
  return (
    <Stack narrow>
      <PageHeader title="Create your admin account" subtitle="Step 1 of 2 · Connecting an agent comes next and is optional." />
      <FormStack action="/api/setup">
        <UsernameField help="2–32 letters, numbers, dots, underscores, or hyphens." error={fieldError('username')} />
        <PasswordField error={fieldError('password')} />
        {error && !['username', 'password'].some(name => fieldError(name)) && <ErrorNote>{error}</ErrorNote>}
        <Btn type="submit" tone="accent">Create account</Btn>
      </FormStack>
      <Gremlet />
    </Stack>
  );
}
