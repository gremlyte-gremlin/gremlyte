import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DevTuiDemo } from './demo';

export const metadata: Metadata = { title: 'Design system' };

export default function Page() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <DevTuiDemo />;
}
