import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import AppShell from "@/components/AppShell";
import { resolveLocale } from "@/lib/i18n/request";
import { listApiTokens } from "@/lib/services/api-tokens";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const ownsAgentToken = user.role !== "ADMIN" && (await listApiTokens(user.id)).some((row) => row.kind === "agent");
  return <AppShell user={{ name: user.name, role: user.role }} ownsAgentToken={ownsAgentToken}>{children}</AppShell>;
}
