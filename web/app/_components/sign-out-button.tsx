import { LogOut } from 'lucide-react';
import { signOutAction } from '@/app/actions/auth';
import { iconButtonClass } from './ui';

export function SignOutButton() {
  return (
    <form action={signOutAction}>
      <button type="submit" className={iconButtonClass} aria-label="Sign out" title="Sign out">
        <LogOut className="h-5 w-5" aria-hidden />
      </button>
    </form>
  );
}
