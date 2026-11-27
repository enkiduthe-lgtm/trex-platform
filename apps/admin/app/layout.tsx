import './style.css';
import { PanelFeedback } from './components/panel-feedback';
export default function Layout({children}:{children:React.ReactNode}){return <html lang="tr"><body>{children}<PanelFeedback /></body></html>}
