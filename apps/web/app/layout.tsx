import './globals.css';
import type { Metadata } from 'next';
import { CookieConsent } from './cookie-consent';
import { LiveSupportWidget } from './live-support-widget';
export const metadata: Metadata = { title: 'Trex Tea Yönetim Portalı', description: 'Trex Tea bayi ve yönetim operasyon portalı', metadataBase: new URL('https://www.trextea.com.tr') };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="tr"><body>{children}<LiveSupportWidget /><CookieConsent /></body></html>; }
