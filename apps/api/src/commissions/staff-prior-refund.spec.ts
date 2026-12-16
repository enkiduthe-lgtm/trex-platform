import { CommissionsService } from './commissions.service';

describe('Staff earnings after a pre-shipment refund', () => {
  it('reconciles the two refunded units for the director and all three executives in the delivery transaction', async () => {
    const recipients = ['a', 'b', 'c', 'director'];
    const query = jest.fn(async (sql:string, args:unknown[]) => {
      if (sql.includes('SELECT sales_channel')) return {rowCount:1, rows:[{sales_channel:'DEALER_PORTAL'}]};
      if (sql.includes('FROM orders')) return {rows:[{status:'DELIVERED', created_at:new Date()}]};
      if (sql.includes('FROM staff_prim_settings')) return {rows:[{id:'settings', executive_count:3, executive_ids:recipients.slice(0,3), director_id:'director'}]};
      if (sql.includes('FROM order_items')) return {rows:[{id:'returned-line',product_id:'tea',quantity:2}]};
      if (sql.includes('FROM staff_prim_rates')) return {rows:[{id:'rate',executive_amount:'6.00',director_amount:'6.00'}]};
      if (sql.includes('INSERT INTO commission_entries')) return {rowCount:1,rows:[{id:args[0]}]};
      if (sql.includes('FROM returns r')) {
        expect(sql).toContain("r.status='REFUNDED'");
        expect(sql).toContain('e.order_item_id=ri.order_item_id');
        expect(sql).toContain("e.calculation_source='STAFF_CHANNEL_POOL_V1'");
        expect(args).toEqual(['order']);
        return {rows:recipients.map(entry_id=>({entry_id,return_id:'refund'}))};
      }
      throw Error(sql);
    });
    const service = new CommissionsService({} as never);
    const client = {query} as never;
    const reverse = jest.spyOn(service,'reverseForOrder').mockResolvedValue({reversed:1});
    await service.awardForDeliveredOrder('order',null,client);
    expect(reverse).toHaveBeenCalledTimes(4);
    for(const id of recipients) expect(reverse).toHaveBeenCalledWith('order',null,expect.any(String),client,'refund',id);
  });
});
