import { useEffect, useState } from "react";

export default function App() {
  const [apiOk, setApiOk] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => setApiOk(r.ok))
      .catch(() => setApiOk(false));
  }, []);

  return (
    <main className="min-h-screen bg-amber-50 text-stone-800 flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl bg-white shadow-sm border border-amber-100 p-8 text-center">
        <h1 className="text-3xl font-bold text-amber-700">Twiggy Genie</h1>
        <p className="mt-2 text-stone-600">Order food by just asking. Chat UI coming soon.</p>
        <p className="mt-6 text-sm">
          API:{" "}
          <span className={apiOk ? "text-green-700" : apiOk === false ? "text-red-700" : "text-stone-500"}>
            {apiOk === null ? "checking…" : apiOk ? "connected" : "unreachable"}
          </span>
        </p>
      </div>
    </main>
  );
}
