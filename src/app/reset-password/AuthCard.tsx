import { BrandMark } from "@/components/NavIcons";
import { t } from "@/lib/i18n";

/** The signed-out card used by the reset and invitation pages, same look as /login. */
export function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="settle w-full max-w-[420px] rounded-xl border border-gray-100 bg-white shadow-sm px-6 py-8">
        <div className="mb-8 text-center">
          <BrandMark className="mx-auto mb-3 h-[38px] w-[34px]" />
          <h1 className="text-xl leading-6 font-semibold tracking-[-0.4px]">{title}</h1>
          <p className="text-[13px] text-gray-500 mt-1">{t("login.procure_to_pay_for_growing")}</p>
        </div>
        {children}
      </div>
    </main>
  );
}
