import { ConflictException } from '@nestjs/common';
import type { WalletClient } from './dealer-wallet';

// All commission writers must hold the finance account row lock before checking.
export async function checkPaymentReference(client:WalletClient, accountId:string, raw?:string) {
  const reference=raw?.trim();
  if(!reference)return null;
  const duplicate=await client.query(`
    SELECT 1 FROM finance_transactions t
    WHERE t.account_id=$1 AND t.kind='PRIME_EXPENSE' AND t.payment_status='PAID'
      AND btrim(t.reference_number)=$2 LIMIT 1
  `,[accountId,reference]);
  if(duplicate.rowCount)throw new ConflictException('Bu havale referansı aynı hesaptan yapılan başka bir prim ödemesinde kayıtlı.');
  return reference;
}
