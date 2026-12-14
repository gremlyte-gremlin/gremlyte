import type { Metadata } from 'next';
import View from './view';

export const metadata: Metadata = { title: { absolute: 'Overview | Gremlyte' } };

export default function Page() {
  return <View />;
}
