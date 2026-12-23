import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import AppShell from "@/components/AppShell";
import { resolveLocale } from "@/lib/i18n/request";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <AppShell user={{ name: user.name, role: user.role }}>{children}</AppShell>;
}
