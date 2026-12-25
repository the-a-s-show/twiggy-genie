import { Plus, X } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { useAuth } from "../auth";
import { ApiError } from "../lib/api";
import { COMMON_ALLERGENS, DIETS, matchSupportedCity, type Diet } from "../lib/types";
import { CityPicker } from "./CityPicker";
import { OTP_AVAILABLE, OtpBadge } from "./OtpVerify";
import { Button, Field, Modal, cx, inputClass } from "./ui";

export const DIET_LABELS: Record<Diet, string> = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
};

function TagInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = (raw: string) => {
    const tags = raw
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (tags.length) onChange([...new Set([...value, ...tags])]);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add(draft);
    } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
  };
  const suggestions = COMMON_ALLERGENS.filter((a) => !value.includes(a));

  return (
    <div>
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2 py-1.5 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-200">
        {value.map((tag) => (
          <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-red-50 py-0.5 pl-2.5 pr-1 text-xs font-medium text-red-800 ring-1 ring-red-200">
            {tag}
            <button type="button" onClick={() => onChange(value.filter((t) => t !== tag))} className="rounded-full p-0.5 hover:bg-red-100" aria-label={`Remove ${tag}`}>
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          onBlur={() => draft && add(draft)}
          placeholder={value.length ? "" : "Type and press Enter"}
          className="min-w-24 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-stone-400"
          aria-label="Add allergen"
        />
      </div>
      {suggestions.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {suggestions.map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => onChange([...value, a])}
              className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs text-stone-600 ring-1 ring-stone-200 hover:bg-stone-50"
            >
              <Plus className="size-3" />
              {a}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function DeleteAccount() {
  const { deleteAccount } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setError(null);
    setBusy(true);
    try {
      await deleteAccount(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the account");
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="border-t border-stone-200 pt-3">
        <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-red-700 hover:underline">
          Delete my account
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded-lg bg-red-50 p-3 ring-1 ring-red-200" role="group" aria-label="Delete account">
      <p className="text-sm text-red-800">
        This deletes your profile, cart, orders and group orders for good. It can't be undone.
      </p>
      <input
        className={inputClass}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (password) void confirm();
          }
        }}
        placeholder="Your password"
        aria-label="Password to confirm"
        autoComplete="current-password"
        maxLength={72}
      />
      {error && <p className="text-sm text-red-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => (setOpen(false), setPassword(""), setError(null))}>
          Keep account
        </Button>
        <Button type="button" variant="danger" size="sm" loading={busy} disabled={!password} onClick={() => void confirm()}>
          Delete forever
        </Button>
      </div>
    </div>
  );
}

export function ProfileEditor({ onClose }: { onClose: () => void }) {
  const { user, updateProfile } = useAuth();
  const [form, setForm] = useState({
    address: user?.address ?? "",
    // A city Twiggy doesn't deliver in starts unselected, with a note asking to choose.
    city: matchSupportedCity(user?.city) ?? "",
    diet: (user?.diet ?? "nonveg") as Diet,
    allergens: user?.allergens ?? [],
    defaultBudget: String(user?.defaultBudget ?? 500),
  });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const unsupportedCity = user?.city && !matchSupportedCity(user.city) ? user.city : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    if (!form.city) {
      setFieldErrors({ city: "Choose the city you want food delivered in." });
      return;
    }
    setBusy(true);
    try {
      await updateProfile({
        address: form.address,
        city: form.city,
        diet: form.diet,
        allergens: form.allergens,
        defaultBudget: Number(form.defaultBudget),
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.issues?.length) setFieldErrors(Object.fromEntries(err.issues.map((i) => [i.path, i.message])));
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Your profile" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {OTP_AVAILABLE && (
          <div className="flex items-center justify-between rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600 ring-1 ring-stone-200">
            <span>Account verification</span>
            <OtpBadge />
          </div>
        )}
        <Field label="Diet" hint="Genie never adds a dish that doesn't fit your diet." error={fieldErrors.diet}>
          <div className="grid grid-cols-2 gap-2">
            {DIETS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setForm({ ...form, diet: d })}
                className={cx(
                  "rounded-lg px-3 py-2 text-sm font-medium ring-1 transition-colors",
                  form.diet === d ? "bg-brand-50 text-brand-700 ring-brand-500" : "bg-white text-stone-600 ring-stone-200 hover:bg-stone-50",
                )}
                aria-pressed={form.diet === d}
              >
                {DIET_LABELS[d]}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Allergens" hint="Dishes containing these are blocked." error={fieldErrors.allergens}>
          <TagInput value={form.allergens} onChange={(allergens) => setForm({ ...form, allergens })} />
        </Field>
        <CityPicker
          value={form.city}
          onChange={(city) => {
            setForm({ ...form, city });
            setFieldErrors(({ city: _gone, ...rest }) => rest);
          }}
          error={fieldErrors.city}
          unsupported={unsupportedCity}
        />
        <Field label="Default budget (₹)" error={fieldErrors.defaultBudget}>
          <input
            className={inputClass}
            type="number"
            min={0}
            step={50}
            value={form.defaultBudget}
            onChange={(e) => setForm({ ...form, defaultBudget: e.target.value })}
          />
        </Field>
        <Field label="Delivery address" error={fieldErrors.address}>
          <textarea className={cx(inputClass, "resize-none")} rows={2} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        </Field>

        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save
          </Button>
        </div>
      </form>
      <div className="mt-4">
        <DeleteAccount />
      </div>
    </Modal>
  );
}
