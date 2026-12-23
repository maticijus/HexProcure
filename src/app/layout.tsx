import type { Metadata } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import "./globals.css";
import { DemoRoot } from "@/components/Demo";
import { isDemo } from "@/lib/demo/mode";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { currentLang, currentLocaleName, t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

// The locale comes from a runtime env var, so nothing may be prerendered at build time.
export const dynamic = "force-dynamic";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export async function generateMetadata(): Promise<Metadata> {
  await resolveLocale();
  return { title: t("app.title"), description: t("app.description") };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await resolveLocale();
  return (
    <html
      lang={currentLang()}
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <LocaleProvider locale={currentLocaleName()}>
          <DemoRoot demo={isDemo()}>{children}</DemoRoot>
        </LocaleProvider>
      </body>
    </html>
  );
}
