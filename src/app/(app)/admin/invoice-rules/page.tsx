import { eq } from "drizzle-orm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { Card, Fact, PageHeader } from "@/components/ui";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { getActiveRuleSet, listRuleTemplates } from "@/lib/services/invoice-rule-sets";
import { currentLocaleName, t } from "@/lib/i18n";
import { DomainError } from "@/lib/services/p2p/shared";
import { ReadOnlyRule } from "./ReadOnlyRule";
import { newKeys } from "./newKeys";
import { RuleRow } from "./RuleRow";
import { SetButton } from "./SetButtons";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

type Template = Awaited<ReturnType<typeof listRuleTemplates>>[number];

function TemplateCard({ tpl, canApply }: { tpl: Template; canApply: boolean }) {
  const inert = tpl.rules.filter((r) => r.maxLevel === "OFF").length;
  return (
    <section data-testid={`template-${tpl.key}`} className="rounded-xl bg-white shadow-sm border border-gray-100 p-5 mb-6 space-y-2">
      <h2 className="text-sm font-semibold">{tpl.title}</h2>
      <p className="text-xs text-gray-500">
        {t("invoice_rules.tpl.version", { version: tpl.version })} | {t("invoice_rules.tpl.as_of", { date: tpl.asOf })}
      </p>
      <p className="text-[13px]">{t("invoice_rules.tpl.counts", { checked: tpl.rules.length - inert, inert })}</p>
      <h3 className="text-xs font-semibold">{t("invoice_rules.tpl.sources")}</h3>
      <ul className="text-xs text-gray-600 list-disc pl-5">
        {tpl.sources.map((s) => (
          <li key={s.url}>
            {t("invoice_rules.tpl.source_line", { title: s.title, version: s.version, readOn: s.readOn })}: {s.url}
          </li>
        ))}
      </ul>
      <LeftToUser items={tpl.leftToUser} />
      {canApply && <SetButton kind="apply" templateKey={tpl.key} title={tpl.title} />}
    </section>
  );
}

function LeftToUser({ items }: { items: Template["leftToUser"] }) {
  if (!items.length) return null;
  return (
    <>
      <h3 className="text-xs font-semibold">{t("invoice_rules.tpl.left_to_user")}</h3>
      <ul className="text-xs text-gray-600 list-disc pl-5">
        {items.map((i) => (
          <li key={i.key}>
            {i.text}
            {i.cite ? ` (${i.cite})` : ""}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The stored set cannot be parsed: say so, and give an admin the two ways out. */
function Unreadable({ title, message, templates }: { title: string; message: string; templates: Template[] | null }) {
  return (
    <div>
      <PageHeader title={title} />
      <p data-testid="rules-unreadable" role="alert" className="rounded-lg bg-red-50 text-red-900 text-[13px] px-4 py-3 mb-4">
        {message}
      </p>
      {templates && (
        <div className="flex flex-wrap gap-3 mb-6">
          <SetButton kind="turn_off" />
          {templates.map((x) => (
            <SetButton key={x.key} kind="replace" templateKey={x.key} title={x.title} />
          ))}
        </div>
      )}
    </div>
  );
}

export default async function InvoiceRulesPage() {
  await resolveLocale();
  const user = await userWithRole(["ADMIN", "FINANCE"]);
  const title = t("nav.invoice_rules");
  if (!user) return <NoAccess title={title} who={t("admin.who_admin_finance")} />;
  const admin = user.role === "ADMIN";
  const templates = await listRuleTemplates(user.id);
  const set = await getActiveRuleSet(user.id).catch((error: unknown) => {
    if (error instanceof DomainError && error.code === "INVALID_STATE") return error;
    throw error;
  });
  if (set instanceof DomainError) return <Unreadable title={title} message={set.message} templates={admin ? templates : null} />;
  const tpl = set ? templates.find((x) => x.key === set.templateKey) : undefined;
  const changed = new Map(set?.diff.changed.map((c) => [c.key, c.members]));
  const applier = set?.appliedByUserId
    ? (await db.select({ name: users.name }).from(users).where(eq(users.id, set.appliedByUserId)))[0]?.name
    : undefined;
  const newer = set && tpl && Number(tpl.version) > set.templateVersion;
  const newKeyList = newer ? newKeys(set, tpl) : [];

  return (
    <div>
      <PageHeader title={title} />
      <p data-testid="rules-disclaimer" className="rounded-lg bg-amber-50 text-amber-900 text-[13px] px-4 py-3 mb-4">
        {t("invoice_rules.disclaimer")}
      </p>
      <p className="text-[13px] text-gray-500 mb-6">{t("invoice_rules.page.intro")}</p>
      {currentLocaleName() !== "en" && (
        <p data-testid="rule-texts-english" className="text-[13px] text-gray-500 mb-4">{t("invoice_rules.rule_texts_english")}</p>
      )}
      {!set && templates.map((x) => <TemplateCard key={x.key} tpl={x} canApply={admin} />)}
      {set && tpl && (
        <>
          <Card>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
              <Fact label={t("invoice_rules.active.template")}>
                {tpl.title} | {t("invoice_rules.tpl.version", { version: set.templateVersion })} | {t("invoice_rules.tpl.as_of", { date: set.templateAsOf })}
              </Fact>
              <Fact label={t("invoice_rules.active.applied_by")}>{applier ?? "-"}</Fact>
              <Fact label={t("invoice_rules.active.applied_at")}>{set.appliedAt.toISOString().slice(0, 16).replace("T", " ")}</Fact>
            </div>
          </Card>
          {newer && (
            <p className="rounded-lg bg-blue-50 text-blue-900 text-[13px] px-4 py-3 mb-4">
              {t("invoice_rules.active.newer", { title: tpl.title, version: tpl.version, current: set.templateVersion, keys: newKeyList.join(", ") || "-" })}
            </p>
          )}
          <Card>
            <ul>
              {set.rules.map((r) =>
                admin ? (
                  <RuleRow key={r.key} rule={r} maxLevel={r.maxLevel} version={set.version} template={changed.get(r.key) ?? null} />
                ) : (
                  <ReadOnlyRule key={r.key} rule={r} />
                ),
              )}
            </ul>
          </Card>
          <div className="mb-6">
            <LeftToUser items={tpl.leftToUser} />
          </div>
          {admin && (
            <div className="flex flex-wrap gap-3 mb-6">
              <SetButton kind="reset_all" version={set.version} />
              <SetButton kind="turn_off" />
              {templates.map((x) => (
                <SetButton key={x.key} kind="replace" templateKey={x.key} title={x.title} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
