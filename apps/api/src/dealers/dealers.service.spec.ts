import { ConflictException } from '@nestjs/common';
import { DealersService } from './dealers.service';
describe('DealersService', () => {
  it('blocks a dealer from becoming its own parent before querying the database', async () => {
    const service = new DealersService({ query: jest.fn() } as never, {} as never);
    await expect(service.setParent('same', 'same', { id: 'actor', email: 'a@trextea.tr', role: 'ADMIN', sessionId: 'session' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('uses the recorded purchase level name in report lines and resolves legacy names by the recorded level ID', async () => {
    const rows=[{order_number:'20261214-000001',dealer_level_name:'Bronz'}];
    const query=jest.fn().mockResolvedValue({rows});
    const service=new DealersService({query} as never,{} as never);

    await expect(service.salesReportDetail('2026-12-01','2026-12-14')).resolves.toEqual(rows);
    const [sql]=query.mock.calls[0];
    expect(sql).toContain("NULLIF(trim(metadata->>'dealerLevelName'),'') AS level_name");
    expect(sql).toContain('COALESCE(a.level_name,l.name) AS dealer_level_name');
    expect(sql).toContain('LEFT JOIN dealer_levels l ON l.id=a.level_id');
    expect(sql).toContain("pending_return.status='INSPECTED'");
    expect(sql).toContain('pending_return.order_id=o.id');
    expect(sql).toContain('pending_item.order_item_id=oi.id');
    expect(sql).toContain('AS pending_refund_quantity');
    expect(sql).toContain("r.status='REFUNDED'");
    expect(sql).not.toContain('l.id=d.dealer_level_id');
  });
});
