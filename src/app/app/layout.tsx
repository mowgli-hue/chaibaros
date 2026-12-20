import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "Chai Bar Team",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Chai Bar" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#f4f5f7", width: "device-width", initialScale: 1, viewportFit: "cover" };

// Auth is enforced per page (requireViewer) so /app/login can live here too.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
