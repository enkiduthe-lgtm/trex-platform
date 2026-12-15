import { NotFoundException } from '@nestjs/common';
import { OrdersService } from './orders.service';
describe('Order detail',()=>{
  it('returns guest contact, address snapshots and persisted payment status',async()=>{
    const order={id:'order',customer_id:'customer-1',customer_email:'guest@example.com',contact_name:'Guest'};
    const item = { id: 'item', product_name: 'Tea', unit_amount: '759.99', quantity: 5, net_quantity: 3, packed_quantity: 5 };
    const db={query:jest.fn().mockResolvedValue({rows:[]}).mockResolvedValueOnce({rows:[order]}).mockResolvedValueOnce({rows:[{recipient_name:'Guest'}]}).mockResolvedValueOnce({rows:[item]}).mockResolvedValueOnce({rows:[{provider:'PAYTR',status:'SUCCEEDED'}]})};
    const result=await new OrdersService(db as never).detail('order');
    expect(result).toMatchObject({...order,address:{recipient_name:'Guest'},items:[item],payments:[{status:'SUCCEEDED'}]});
    expect(db.query.mock.calls.every(call=>call[1][0]==='order')).toBe(true);
    expect(db.query.mock.calls[0][0]).toContain('COALESCE(c.email,cs.contact_email)');
    expect(db.query.mock.calls[0][0]).toContain('o.customer_id');
    expect(db.query.mock.calls[2][0]).toContain('pk.packed_at IS NOT NULL');
    expect(db.query.mock.calls[2][0]).toContain('COALESCE(pi.expected_quantity,0) END AS packed_quantity');
  });
  it('rejects an unknown order before reading its data',async()=>{
    const db={query:jest.fn().mockResolvedValue({rows:[]})};
    await expect(new OrdersService(db as never).detail('missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
  it('uses the saved dealer level for order detail without falling back to the current assignment',async()=>{
    const order={id:'order',dealer_id:'dealer',dealer_level_name:'Bronz'};
    const query=jest.fn().mockResolvedValue({rows:[]}).mockResolvedValueOnce({rows:[order]});
    await expect(new OrdersService({query} as never).detail('order')).resolves.toMatchObject(order);
    const sql=query.mock.calls[0][0];
    expect(sql).toContain("metadata->>'dealerLevelId'");
    expect(sql).toContain("metadata->>'dealerLevelName'");
    expect(sql).toContain('COALESCE(origin.level_name,level.name) AS dealer_level_name');
    expect(sql).toContain('level.id::text=origin.level_id');
    expect(sql).not.toContain('level.id=dealer.dealer_level_id');
  });
});
