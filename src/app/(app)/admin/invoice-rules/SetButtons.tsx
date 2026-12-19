"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/lib/i18n";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, ErrorNote } from "@/components/ui";
import { call, isStale } from "./call";

const ACTIVE = "/api/v1/invoice-rules/active";

type Kind = "apply" | "replace" | "reset_all" | "turn_off";

interface Props {
  kind: Kind;
  /** Template key, for apply and replace. */
  templateKey?: string;
  title?: string;
  version?: number;
}

/** One button for apply, replace, reset all and turn off. Each asks first with a native confirm. */
export function SetButton({ kind, templateKey, title = "", version }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function click() {
    const ask = {
      apply: t("invoice_rules.tpl.apply_confirm", { title }),
      replace: t("invoice_rules.set.apply_another_confirm", { title }),
      reset_all: t("invoice_rules.set.reset_all_confirm"),
      turn_off: t("invoice_rules.set.turn_off_confirm"),
    }[kind];
    if (!confirm(ask)) return;
    const result =
      kind === "turn_off"
        ? await call("DELETE", ACTIVE)
        : kind === "reset_all"
          ? await call("POST", `${ACTIVE}/reset`, { version })
          : await call("POST", ACTIVE, { templateKey, replace: kind === "replace" });
    setError(result.ok ? null : isStale(result) ? t("invoice_rules.err.stale") : result.message);
    router.refresh();
  }

  const label = {
    apply: t("invoice_rules.tpl.apply"),
    replace: `${t("invoice_rules.set.apply_another")}: ${title}`,
    reset_all: t("invoice_rules.set.reset_all"),
    turn_off: t("invoice_rules.set.turn_off"),
  }[kind];
  const style = kind === "turn_off" ? BTN_DANGER : kind === "apply" ? BTN_PRIMARY : BTN_SECONDARY;
  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" className={style} onClick={click}>
        {label}
      </button>
      <ErrorNote message={error} />
    </span>
  );
}
