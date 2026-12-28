'use client';

import Link from 'next/link';
import {AdminNav} from '../../components/admin-nav';
import {DealerTeam} from '../../components/dealer-team';
import {useOrderPermissions} from '../../lib/use-order-permissions';

export default function DealerNetworkPage() {
  const access=useOrderPermissions();
  return <main>
    <AdminNav/>
    <section className="dealer-workspace">
      <Link href="/bayiler">← Bayiler ve başvurular</Link>
      {access.checking?<p role="status">Yetkiler kontrol ediliyor…</p>:
        access.role==='SUPER_ADMIN'?<DealerTeam director/>:
          <p role="alert">{access.error||'Bu ekran yalnız müdür hesabına açıktır.'}</p>}
    </section>
  </main>;
}
