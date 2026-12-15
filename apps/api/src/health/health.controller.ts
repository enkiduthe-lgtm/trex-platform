import { Controller, Get, Inject, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Queue } from 'bullmq';
import { DatabaseService } from '../database/database.service';
import { DEFAULT_QUEUE } from '../jobs/jobs.constants';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { waitForQueueReady } from '../jobs/queue-ready';
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService, @Inject(DEFAULT_QUEUE) private readonly queue: Queue) {}
  @Get('live') live() { return { status: 'ok' }; }
  @Get() async ready() {
    const [database, queue] = await Promise.allSettled([this.db.query('SELECT 1'), waitForQueueReady(this.queue)]);
    const checks = { database: database.status === 'fulfilled' ? 'up' : 'down', queue: queue.status === 'fulfilled' ? 'up' : 'down' };
    if (database.status === 'rejected' || queue.status === 'rejected') throw new ServiceUnavailableException({ status: 'error', checks });
    return { status: 'ok', checks };
  }
  @Get('integrity') @UseGuards(JwtAuthGuard, RolesGuard) @RequireRoles(Roles.SUPER_ADMIN)
  async integrity() {
    try {
      const [migration] = await Promise.all([
        this.db.query<{ name: string; applied_at: string }>('SELECT name,applied_at FROM schema_migrations ORDER BY applied_at DESC,name DESC LIMIT 1'),
        this.queue.waitUntilReady(),
      ]);
      const paymentProvider = process.env.PAYMENT_PROVIDER ?? 'missing';
      const shippingProvider = process.env.SHIPPING_PROVIDER ?? 'missing';
      const notificationProvider = process.env.NOTIFICATION_PROVIDER ?? 'missing';
      const mediaConfigured = Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET && process.env.R2_PUBLIC_BASE_URL);
      const invoicingConfigured = Boolean(process.env.PARASUT_COMPANY_ID && process.env.PARASUT_CLIENT_ID && process.env.PARASUT_CLIENT_SECRET && process.env.PARASUT_USERNAME && process.env.PARASUT_PASSWORD);
      return {
        status: 'ok',
        build: (process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? 'local').slice(0, 12),
        environment: process.env.NODE_ENV ?? 'development',
        migration: migration.rows[0] ?? null,
        dependencies: { database: 'up', queue: 'up' },
        providers: {
          payment: { configured: paymentProvider !== 'missing' && paymentProvider !== 'mock', kind: paymentProvider },
          shipping: { configured: shippingProvider !== 'missing' && shippingProvider !== 'mock', kind: shippingProvider },
          notification: { configured: notificationProvider !== 'missing' && notificationProvider !== 'mock', kind: notificationProvider },
          media: { configured: mediaConfigured, kind: mediaConfigured ? 'cloudflare-r2' : 'missing' },
          invoicing: { configured: invoicingConfigured, kind: invoicingConfigured ? 'parasut' : 'missing' },
        },
      };
    } catch { throw new ServiceUnavailableException({ status: 'error', message: 'Çalışma zamanı bütünlüğü doğrulanamadı' }); }
  }
  @Get('integrity/reconciliation') @UseGuards(JwtAuthGuard, RolesGuard) @RequireRoles(Roles.SUPER_ADMIN)
  async reconciliation() {
    try {
      const [paymentsWithoutOrders, paidOrdersWithoutPayments, invalidInventory, cancelledReservations, unlinkedCollections] = await Promise.all([
        this.db.query<{ count: string }>("SELECT count(*)::text count FROM payments p LEFT JOIN orders o ON o.checkout_id=p.checkout_id WHERE p.status='SUCCEEDED' AND o.id IS NULL"),
        this.db.query<{ count: string }>("SELECT count(*)::text count FROM orders o WHERE o.status='PAID' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.checkout_id=o.checkout_id AND p.status='SUCCEEDED')"),
        this.db.query<{ count: string }>('SELECT count(*)::text count FROM inventory WHERE physical_quantity<0 OR reserved_quantity<0 OR reserved_quantity>physical_quantity'),
        this.db.query<{ count: string }>("SELECT count(*)::text count FROM stock_reservations r JOIN orders o ON o.checkout_id=r.reference_id WHERE r.reference_type='checkout' AND r.status='ACTIVE' AND o.status='CANCELLED'"),
        this.db.query<{ count: string }>("SELECT count(*)::text count FROM finance_transactions WHERE kind='COLLECTION' AND payment_status='PAID' AND approved_at IS NOT NULL AND order_id IS NULL"),
      ]);
      const checks = {
        paymentsWithoutOrders: Number(paymentsWithoutOrders.rows[0]?.count ?? 0),
        paidOrdersWithoutPayments: Number(paidOrdersWithoutPayments.rows[0]?.count ?? 0),
        invalidInventory: Number(invalidInventory.rows[0]?.count ?? 0),
        cancelledReservations: Number(cancelledReservations.rows[0]?.count ?? 0),
        unlinkedCollections: Number(unlinkedCollections.rows[0]?.count ?? 0),
      };
      return { status: Object.values(checks).every(value => value === 0) ? 'ok' : 'attention', checks };
    } catch { throw new ServiceUnavailableException({ status: 'error', message: 'Uzlaştırma kontrolü çalıştırılamadı' }); }
  }
  @Get('integrity/release-readiness') @UseGuards(JwtAuthGuard, RolesGuard) @RequireRoles(Roles.SUPER_ADMIN)
  async releaseReadiness() {
    try {
      const [legal, dealers] = await Promise.all([
        this.db.query<{ count: string; dealer_agreement_published: boolean }>(`SELECT count(*)::text AS count,
          COALESCE(bool_or(code='bayilik-sozlesmesi'),false) AS dealer_agreement_published
          FROM legal_documents WHERE is_active AND published_at IS NOT NULL`),
        this.db.query<{ missing_level: string }>(`SELECT count(*)::text AS missing_level
          FROM dealers d LEFT JOIN dealer_levels l ON l.id=d.dealer_level_id AND l.is_active
          WHERE d.status='ACTIVE' AND d.archived_at IS NULL AND l.id IS NULL
            AND EXISTS (SELECT 1 FROM dealer_user_accounts a JOIN users u ON u.id=a.user_id
              WHERE a.dealer_id=d.id AND u.is_active AND u.role='DEALER')`),
        this.queue.waitUntilReady(),
      ]);
      const origin = process.env.CORS_ORIGIN ?? '';
      const siteUrl = process.env.PUBLIC_WEB_URL ?? '';
      const checks = {
        productionEnvironment: process.env.NODE_ENV === 'production',
        publicSiteDomain: siteUrl === 'https://www.trextea.com.tr',
        corsIncludesPublicDomain: origin.split(',').map(value => value.trim()).includes('https://www.trextea.com.tr'),
        legalDocumentCount: Number(legal.rows[0]?.count ?? 0),
        dealerAgreementPublished: legal.rows[0]?.dealer_agreement_published === true,
        activePortalDealersWithoutLevel: Number(dealers.rows[0]?.missing_level ?? 0),
        paymentConfigured: Boolean(process.env.PAYMENT_PROVIDER && process.env.PAYMENT_PROVIDER !== 'mock'),
        shippingConfigured: Boolean(process.env.SHIPPING_PROVIDER && process.env.SHIPPING_PROVIDER !== 'mock'),
        notificationConfigured: Boolean(process.env.NOTIFICATION_PROVIDER && process.env.NOTIFICATION_PROVIDER !== 'mock'),
        mediaStorageConfigured: Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET && process.env.R2_PUBLIC_BASE_URL),
        invoicingConfigured: Boolean(process.env.PARASUT_COMPANY_ID && process.env.PARASUT_CLIENT_ID && process.env.PARASUT_CLIENT_SECRET && process.env.PARASUT_USERNAME && process.env.PARASUT_PASSWORD),
      };
      const blockers = [
        !checks.productionEnvironment && 'Üretim ortamı etkin değil',
        !checks.publicSiteDomain && 'Ana site adresi trextea.com.tr değil',
        !checks.corsIncludesPublicDomain && 'Ana site için CORS tanımı eksik',
        checks.legalDocumentCount === 0 && 'Yayınlanmış yasal doküman yok',
        !checks.dealerAgreementPublished && 'Bayi siparişleri için bayilik sözleşmesi yayımlanmalı',
        checks.activePortalDealersWithoutLevel > 0 && `${checks.activePortalDealersWithoutLevel} aktif portal bayisinin fiyat seviyesi eksik veya pasif`,
        !checks.paymentConfigured && 'Canlı ödeme sağlayıcısı yapılandırılmamış',
        !checks.shippingConfigured && 'Canlı kargo sağlayıcısı yapılandırılmamış',
        !checks.notificationConfigured && 'Canlı e-posta sağlayıcısı yapılandırılmamış',
        !checks.mediaStorageConfigured && 'Kalıcı görsel depolama yapılandırılmamış',
        !checks.invoicingConfigured && 'Paraşüt fatura bağlantısı yapılandırılmamış',
      ].filter(Boolean);
      return { status: blockers.length ? 'attention' : 'ready', checks, blockers };
    } catch { throw new ServiceUnavailableException({ status: 'error', message: 'Yayın hazırlık kontrolü çalıştırılamadı' }); }
  }
}
