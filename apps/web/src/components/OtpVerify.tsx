import { BadgeCheck, KeyRound, ShieldQuestion } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../auth";
import { ApiError, api } from "../lib/api";
import { Button, Modal, cx, inputClass } from "./ui";

/**
 * Optional OTP verification. Nothing in the app requires it: it only adds a
 * "Verified" badge. One status per signed-in user, shared by every badge.
 *
 * A production server has no SMS or email provider, so it answers every code
 * request with 503 OTP_DELIVERY_NOT_CONFIGURED, and the status endpoint does
 * not say whether delivery works. The UI is therefore shown only in a Vite dev
 * build (whose server runs in dev mode and returns the code on screen), or when
 * the build sets VITE_OTP_ENABLED=true. VITE_OTP_ENABLED=false hides it even in
 * dev, for a dev build that talks to a production server.
 */
const OTP_FLAG = import.meta.env.VITE_OTP_ENABLED as string | undefined;
export const OTP_AVAILABLE = OTP_FLAG === "true" || (OTP_FLAG !== "false" && import.meta.env.DEV);

type Status = { verified: boolean; verifiedAt: string | null };
const EVENT = "twiggy:otp-status";
let cache: { userId: string; status: Status } | null = null;

function useOtpStatus(userId: string | undefined) {
  const [status, setStatus] = useState<Status | null>(cache && cache.userId === userId ? cache.status : null);
  useEffect(() => {
    if (!userId || !OTP_AVAILABLE) return;
    const onChange = () => cache?.userId === userId && setStatus(cache.status);
    window.addEventListener(EVENT, onChange);
    if (!cache || cache.userId !== userId) {
      api.otpStatus().then(
        (s) => {
          cache = { userId, status: s };
          window.dispatchEvent(new Event(EVENT));
        },
        () => {},
      );
    }
    return () => window.removeEventListener(EVENT, onChange);
  }, [userId]);
  return status;
}

function markVerified(userId: string, verifiedAt: string) {
  cache = { userId, status: { verified: true, verifiedAt } };
  window.dispatchEvent(new Event(EVENT));
}

/** "Verified" pill, or a small "Verify with OTP" button that opens the modal. */
export function OtpBadge({ className, compact }: { className?: string; compact?: boolean }) {
  const { user } = useAuth();
  const status = useOtpStatus(user?.id);
  const [open, setOpen] = useState(false);
  if (!OTP_AVAILABLE || !user || !status) return null;

  if (status.verified) {
    return (
      <span
        className={cx("inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200", className)}
        title={status.verifiedAt ? `Verified ${new Date(status.verifiedAt).toLocaleString()}` : "Verified"}
      >
        <BadgeCheck className="size-3.5" /> Verified
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cx(
          "inline-flex items-center gap-1 rounded-full bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-stone-600 ring-1 ring-stone-200 hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200",
          className,
        )}
        title="Optional: confirm your account with a one-time code"
      >
        <ShieldQuestion className="size-3.5" />
        {compact ? "Verify" : "Verify with OTP"}
        <span className="font-normal text-stone-400">(optional)</span>
      </button>
      {open && <OtpModal userId={user.id} onClose={() => setOpen(false)} />}
    </>
  );
}

function OtpModal({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [sent, setSent] = useState<{ to: string; expiresAt: string; devOtpHint?: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function send() {
    setBusy("send");
    setError(null);
    try {
      setSent(await api.otpRequest());
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a code");
    } finally {
      setBusy(null);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy("verify");
    setError(null);
    try {
      const r = await api.otpVerify(code);
      markVerified(userId, r.verifiedAt);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify");
      // Locked or expired: the next step is a new code.
      if (err instanceof ApiError && ["OTP_LOCKED", "OTP_EXPIRED", "OTP_NOT_FOUND"].includes(err.code ?? "")) setSent(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal title="Verify your account" onClose={onClose}>
      {done ? (
        <div className="space-y-3 text-center">
          <BadgeCheck className="mx-auto size-10 text-emerald-600" />
          <p className="text-sm text-stone-700">Your account is verified.</p>
          <Button onClick={onClose} className="w-full">
            Done
          </Button>
        </div>
      ) : (
        <div className="space-y-4 text-sm">
          <p className="text-stone-600">
            Optional. Ordering works without it. We send a 6-digit code that is valid for 5 minutes, with up to 5 tries.
          </p>
          {!sent ? (
            <Button className="w-full" loading={busy === "send"} onClick={() => void send()}>
              <KeyRound className="size-4" />
              Send me a code
            </Button>
          ) : (
            <form onSubmit={verify} className="space-y-3">
              <p className="text-stone-600">
                Code sent to <span className="font-medium text-stone-900">{sent.to}</span>.
              </p>
              {sent.devOtpHint && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                  Dev mode (no email is sent): your code is <span className="font-mono font-semibold tracking-widest">{sent.devOtpHint}</span>
                </p>
              )}
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                aria-label="6-digit code"
                className={cx(inputClass, "text-center font-mono text-lg tracking-[0.4em]")}
                autoFocus
              />
              <div className="flex gap-2">
                <Button type="button" variant="secondary" loading={busy === "send"} onClick={() => void send()}>
                  New code
                </Button>
                <Button type="submit" className="flex-1" disabled={code.length !== 6} loading={busy === "verify"}>
                  Verify
                </Button>
              </div>
            </form>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
