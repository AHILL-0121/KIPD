import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// A private link sent to one customer: it must never appear in a search engine.
export const metadata: Metadata = {
  title: 'Account statement',
  robots: { index: false, follow: false, nocache: true },
};

export default function StatementLayout({ children }: { children: ReactNode }) {
  return children;
}
