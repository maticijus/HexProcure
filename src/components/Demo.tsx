"use client";

import { createContext, useContext } from "react";
import { DEMO_LOGINS, DEMO_PASSWORD } from "@/lib/demo/mode";
import { enumLabel, t } from "@/lib/i18n";

// The switch is read on the server (root layout) and handed down; the browser has no env to read.
const Demo = createContext(false);

export function DemoRoot({ demo, children }: { demo: boolean; children: React.ReactNode }) {
  return (
    <Demo.Provider value={demo}>
      {demo && (
        <div role="status" data-testid="demo-banner" className="w-full bg-amber-100 text-amber-900 text-center text-[13px] font-semibold px-4 py-1.5">
          {t("app.demo_banner")}
        </div>
      )}
      {children}
    </Demo.Provider>
  );
}

export function DemoLogins() {
  if (!useContext(Demo)) return null;
  return (
    <section data-testid="demo-logins" aria-labelledby="demo-logins-title" className="mt-6 border-t border-gray-100 pt-4 text-[13px] text-gray-700">
      <h2 id="demo-logins-title" className="font-semibold">{t("login.demo_title")}</h2>
      <ul className="mt-2 space-y-1">
        {DEMO_LOGINS.map(({ email, role }) => (
          <li key={email} className="flex justify-between gap-3">
            <span>{enumLabel("role", role)}</span>
            <code className="select-all">{email}</code>
          </li>
        ))}
      </ul>
      <p className="mt-2">
        {t("login.demo_password")} <code className="select-all">{DEMO_PASSWORD}</code>
      </p>
      <p className="mt-2">{t("login.demo_shared")}</p>
    </section>
  );
}
