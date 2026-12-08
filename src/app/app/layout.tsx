import type { Metadata, Viewport } from "next";
import { requireViewer } from "@/lib/access";

export const metadata: Metadata = {
  title: "Chai Bar Team",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Chai Bar" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#5b3a1e", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireViewer();
  return <>{children}</>;
}
