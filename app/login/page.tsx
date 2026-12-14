import type { Metadata } from 'next';
import { ErrorNote, FormStack, Gremlet, PageHeader, Stack, Note } from '@/components/tui';
import { PasswordField, UsernameField } from '@/components/user-fields';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; changed?: string }> }) {
  const { error, changed } = await searchParams;
  return (
    <Stack narrow>
      <PageHeader title="Sign in to Gremlyte" />
      {changed && <Note>Password changed. Sign in with your new password.</Note>}
      <FormStack action="/api/auth/login" nativeSubmit={{ label: 'Sign in', pending: 'Signing in…' }}>
        {error && <ErrorNote focus>{error === 'rate' ? 'Too many attempts. Wait a few minutes before trying again.' : 'Incorrect username or password.'}</ErrorNote>}
        <UsernameField />
        <PasswordField current />
      </FormStack>
      <Note>Need help signing in? Contact your dashboard administrator.</Note>
      <Gremlet />
    </Stack>
  );
}
