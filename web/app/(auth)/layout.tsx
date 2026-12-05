import type { ReactNode } from 'react';
import { BrandMark } from '@/app/_components/ui';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-10">
      <div className="mb-8">
        <BrandMark />
      </div>
      {children}
    </main>
  );
}
