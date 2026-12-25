import { useState, type FormEvent } from "react";
import { useAuth } from "../auth";
import { ApiError } from "../lib/api";
import { DIETS, type Diet } from "../lib/types";
import { CityPicker } from "./CityPicker";
import { DIET_LABELS } from "./ProfileEditor";
import { Button, Field, Modal, cx, inputClass } from "./ui";

export function AuthModal({ onClose }: { onClose?: () => void }) {
  const { login, signup } = useAuth();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [form, setForm] = useState({ name: "", email: "", password: "", city: "", diet: "nonveg" as Diet });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    if (mode === "signup" && !form.city) {
      setFieldErrors({ city: "Choose the city you want food delivered in." });
      return;
    }
    setBusy(true);
    try {
      if (mode === "login") await login(form.email, form.password);
      else
        await signup({
          name: form.name,
          email: form.email,
          password: form.password,
          diet: form.diet,
          city: form.city,
        });
      onClose?.();
    } catch (err) {
      if (err instanceof ApiError && err.issues?.length) {
        setFieldErrors(Object.fromEntries(err.issues.map((i) => [i.path, i.message])));
        setError("Please fix the highlighted fields.");
      } else setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={mode === "login" ? "Welcome back" : "Create your account"} onClose={onClose}>
      <div className="mb-4 grid grid-cols-2 rounded-lg bg-stone-100 p-1 text-sm font-medium">
        {(["login", "signup"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => {
              setMode(m);
              setError(null);
              setFieldErrors({});
            }}
            className={cx("rounded-md py-1.5 transition-colors", mode === m ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
          >
            {m === "login" ? "Log in" : "Sign up"}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="space-y-3">
        {mode === "signup" && (
          <Field label="Name" error={fieldErrors.name}>
            <input className={inputClass} value={form.name} onChange={set("name")} required autoComplete="name" />
          </Field>
        )}
        <Field label="Email" error={fieldErrors.email}>
          <input className={inputClass} type="email" value={form.email} onChange={set("email")} required autoComplete="email" />
        </Field>
        <Field label="Password" hint={mode === "signup" ? "8–72 characters" : undefined} error={fieldErrors.password}>
          <input
            className={inputClass}
            type="password"
            value={form.password}
            onChange={set("password")}
            required
            minLength={mode === "signup" ? 8 : 1}
            maxLength={72}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </Field>
        {mode === "signup" && (
          <>
            <CityPicker
              value={form.city}
              onChange={(city) => {
                setForm({ ...form, city });
                setFieldErrors(({ city: _gone, ...rest }) => rest);
              }}
              error={fieldErrors.city}
            />
            <Field label="Diet" error={fieldErrors.diet}>
              <select className={inputClass} value={form.diet} onChange={set("diet")}>
                {DIETS.map((d) => (
                  <option key={d} value={d}>
                    {DIET_LABELS[d]}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}

        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

        <Button type="submit" loading={busy} className="w-full">
          {mode === "login" ? "Log in" : "Create account"}
        </Button>
        {mode === "signup" && (
          <>
            <p className="text-center text-xs text-stone-500">You can add allergens and a budget in your profile next.</p>
            <p className="rounded-lg bg-stone-50 px-3 py-2 text-xs leading-relaxed text-stone-600 ring-1 ring-stone-200">
              <span className="font-medium text-stone-700">Privacy:</span> Genie's replies come from Google Gemini, with Groq as a backup. Each
              message sends them your name, diet, allergens, city, budget and recent orders, and Google's free tier may use that to improve
              its products. Your email, password and address are never sent. This is a demo, so please don't enter anything private. You can
              delete your account at any time from your profile.
            </p>
          </>
        )}
      </form>
    </Modal>
  );
}
