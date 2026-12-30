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
        access.role==='ADMIN'&&access.permissions.viewDealer?<DealerTeam director manager canChat={access.permissions.editDealer} showShares={access.permissions.viewCommissions}/>:
          <p role="alert">{access.error||'Bayi ağına erişim yetkiniz yok.'}</p>}
    </section>
  </main>;
}
