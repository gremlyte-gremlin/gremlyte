import type { Metadata } from 'next';
import View from './view';

export const metadata: Metadata = { title: 'Approval History' };

export default function Page() {
  return <View />;
}
