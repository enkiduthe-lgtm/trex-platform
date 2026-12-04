import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'crypto';

@Injectable()
export class PaytrPaymentProvider {
  async initialize(input: { amount: string; currency: string; reference: string; email: string; name: string; phone: string; address: string; basket: string; userIp: string; panel?: boolean }) {
    const merchantId = process.env.PAYTR_MERCHANT_ID; const key = process.env.PAYTR_MERCHANT_KEY; const salt = process.env.PAYTR_MERCHANT_SALT;
    if (!merchantId || !key || !salt) throw new ServiceUnavailableException('PayTR ayarları eksik');
    const amount = String(Math.round(Number(input.amount) * 100)); const testMode = process.env.PAYTR_TEST_MODE === '1' ? '1' : '0';
    const reference = input.reference.replace(/-/g, '');
    const currency = input.panel && input.currency === 'TRY' ? 'TL' : input.currency;
    const noInstallment = input.panel ? '1' : '0'; const maxInstallment = '0';
    const tokenData = `${merchantId}${input.userIp}${reference}${input.email}${amount}${input.basket}${noInstallment}${maxInstallment}${currency}${testMode}`;
    const token = createHmac('sha256', key).update(`${tokenData}${salt}`).digest('base64');
    const body = new URLSearchParams({ merchant_id: merchantId, user_ip: input.userIp, merchant_oid: reference, email: input.email, payment_amount: amount, currency, test_mode: testMode, merchant_ok_url: input.panel ? "https://trextea.com.tr/odeme-sonucu" : `${process.env.PUBLIC_WEB_URL ?? 'https://www.trextea.com.tr'}/siparis/basarili`, merchant_fail_url: input.panel ? "https://trextea.com.tr/odeme-sonucu" : `${process.env.PUBLIC_WEB_URL ?? 'https://www.trextea.com.tr'}/siparis/basarisiz`, user_name: input.name, user_address: input.address, user_phone: input.phone, user_basket: input.basket, debug_on: testMode, no_installment: noInstallment, max_installment: maxInstallment, timeout_limit: '30', lang: 'tr', paytr_token: token });
    let response: Response;
    let result: { status?: string; token?: string };
    try {
      response = await fetch('https://www.paytr.com/odeme/api/get-token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body,
        redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      result = await response.json() as typeof result;
    } catch {
      throw new ServiceUnavailableException('PayTR ödeme servisine şu anda ulaşılamıyor.');
    }
    if (!response.ok || result?.status !== 'success' || typeof result.token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(result.token)) {
      throw new ServiceUnavailableException('PayTR ödeme ekranı açılamadı. Sipariş ve mağaza ayarlarını kontrol edin.');
    }
    return { providerReference: reference, redirectUrl: `https://www.paytr.com/odeme/guvenli/${result.token}` };
  }
}
