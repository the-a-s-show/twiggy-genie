import { LogOut, MapPin, Settings2, ShieldCheck, Sparkles, Wallet } from "lucide-react";
import { useAuth } from "../auth";
import { formatInr } from "../lib/types";
import { DIET_LABELS } from "./ProfileEditor";
import { Button, DietBadge } from "./ui";

export function ProfileBar({ onEditProfile, onOpenSecurityLab }: { onEditProfile: () => void; onOpenSecurityLab?: () => void }) {
  const { user, logout } = useAuth();
  return (
    <header className="flex items-center gap-3 border-b border-stone-200 bg-white px-4 py-2.5">
      <div className="flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-xl bg-brand-600 text-white">
          <Sparkles className="size-4" />
        </span>
        <span className="text-base font-bold tracking-tight text-stone-900">
          Twiggy <span className="text-brand-600">Genie</span>
        </span>
      </div>

      {user && (
        <>
          <button
            onClick={onEditProfile}
            className="ml-auto hidden items-center gap-2 rounded-lg px-2 py-1 text-xs text-stone-600 hover:bg-stone-50 md:flex"
            title="Edit profile"
          >
            <span className="font-medium text-stone-900">{user.name}</span>
            <span title={DIET_LABELS[user.diet]}>
              <DietBadge diet={user.diet} />
            </span>
            {user.allergens.length > 0 && (
              <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-800 ring-1 ring-red-200">
                No {user.allergens.join(", ")}
              </span>
            )}
            {user.city && (
              <span className="flex items-center gap-0.5">
                <MapPin className="size-3" />
                {user.city}
              </span>
            )}
            <span className="flex items-center gap-0.5">
              <Wallet className="size-3" />
              {formatInr(user.defaultBudget)}
            </span>
          </button>
          <div className="ml-auto flex items-center gap-1 md:ml-0">
            {onOpenSecurityLab && (
              <Button variant="ghost" size="sm" onClick={onOpenSecurityLab} aria-label="Open Security Lab" title="Prompt-injection lab and guardrails">
                <ShieldCheck className="size-4 text-emerald-600" />
                <span className="hidden sm:inline">Security Lab</span>
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onEditProfile} aria-label="Edit profile">
              <Settings2 className="size-4" />
              <span className="hidden sm:inline">Profile</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={logout} aria-label="Log out">
              <LogOut className="size-4" />
            </Button>
          </div>
        </>
      )}
    </header>
  );
}
