import { signOut } from '@/app/(auth)/actions';
import { cn } from '@/components/ui/cn';
import { LogOutIcon } from '@/components/ui/icons';

export function SignOutButton({ label, className }: { label: string; className?: string }) {
  return (
    <form action={signOut}>
      <button
        type="submit"
        className={cn(
          'inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        <LogOutIcon className="size-4" />
        {label}
      </button>
    </form>
  );
}
