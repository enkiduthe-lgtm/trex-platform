import './style.css';
import { PanelFeedback } from './components/panel-feedback';
import { LiveSupportWidget } from './components/live-support-widget';
import { Suspense } from 'react';
export default function Layout({children}:{children:React.ReactNode}){return <html lang="tr"><body>{children}<LiveSupportWidget /><Suspense fallback={null}><PanelFeedback /></Suspense></body></html>}
