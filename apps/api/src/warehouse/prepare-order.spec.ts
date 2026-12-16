import { WarehouseService } from './warehouse.service';

describe('One-click order preparation', () => {
  function setup(status = 'PAID', existing: unknown = undefined, reservedQuantity = 2, preparationAllowed=false, requiredQuantity:number|string=2) {
    const query = jest.fn().mockResolvedValueOnce({ rows: [{ status, checkout_id: 'checkout' }] })
      .mockResolvedValueOnce({ rows: [{ sales_status:status, fulfillment_hold:false, preparation_allowed:preparationAllowed }] })
      .mockResolvedValueOnce({ rows: existing ? [existing] : [] })
      .mockResolvedValueOnce({ rows: [{ warehouse_id: 'warehouse', product_id: 'product', quantity: reservedQuantity }] })
      .mockResolvedValueOnce({ rows: [{ id: 'item', product_id: 'product', sku:'TREX-TEA', quantity: requiredQuantity }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'pick' }] }).mockResolvedValue({ rows: [] });
    return { query, service: new WarehouseService({ transaction: async (work: (client: unknown) => unknown) => work({ query }) } as never) };
  }
  it('completes preparation and opens packing without consuming inventory', async () => {
    const { query, service } = setup();
    await expect(service.prepareOrder('order', 'user')).resolves.toEqual({ id: 'pick', status: 'COMPLETED', replayed: false });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('expected_quantity,picked_quantity'), ['pick', 'item', 2]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO packing_sessions'), ['pick', 'user']);
    expect(query.mock.calls.some(([sql]) => /UPDATE inventory|UPDATE payments|UPDATE stock_reservations/.test(sql))).toBe(false);
  });
  it.each(['PENDING_PAYMENT', 'CANCELLED', 'SHIPPED', 'DELIVERED'])('rejects %s orders before opening a pick', async status => {
    const { query, service } = setup(status);
    await expect(service.prepareOrder('order', 'user')).rejects.toThrow('Ödemesi Onaylanan');
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('prepares a processing COD order before packing',async()=>{const {service}=setup('PROCESSING',{id:'pick',status:'OPEN',warehouse_id:'warehouse'},2,true);await expect(service.prepareOrder('order','user')).resolves.toMatchObject({status:'COMPLETED'});});
  it('does not bypass payment for processing transfers',async()=>{const {service}=setup('PROCESSING',{id:'pick',status:'OPEN'},2,false);await expect(service.prepareOrder('order','user')).rejects.toThrow('Hazırlama Aşamasında');});
  it('does not duplicate already completed preparation', async () => {
    const { query, service } = setup('PAID', { id: 'pick', status: 'COMPLETED' });
    await expect(service.prepareOrder('order', 'user')).resolves.toMatchObject({ id: 'pick', replayed: true });
    expect(query).toHaveBeenCalledTimes(3);
  });
  it('accepts PostgreSQL quantities returned as strings', async () => {
    const {query,service}=setup('PAID',undefined,2,false,'2');
    await expect(service.prepareOrder('order','user')).resolves.toMatchObject({status:'COMPLETED'});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('expected_quantity,picked_quantity'),['pick','item',2]);
  });
  it('identifies a reservation held in a different warehouse from the existing pick', async () => {
    const {query,service} = setup('PAID',{id:'pick',status:'OPEN',warehouse_id:'other-warehouse'});
    await expect(service.prepareOrder('order','user')).rejects.toThrow('hazırlık kaydındaki depodan farklı');
    expect(query).toHaveBeenCalledTimes(5);
  });
  it('rejects incomplete reservations before writing preparation', async () => {
    const { query, service } = setup('PAID', undefined, 1);
    await expect(service.prepareOrder('order', 'user')).rejects.toThrow('TREX-TEA: gereken 2, ayrılan 1');
    expect(query).toHaveBeenCalledTimes(5);
  });
  it('reopens an unpacked cancelled pick using only the units left after a partial return', async () => {
    const { query, service } = setup('PAID', { id: 'original-pick', status: 'CANCELLED', warehouse_id: 'warehouse' }, 3, true, '3');

    await expect(service.prepareOrder('order', 'user')).resolves.toEqual({ id: 'original-pick', status: 'COMPLETED', replayed: false });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('pk.packed_at IS NOT NULL'), ['original-pick', 'warehouse', 'user']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('previousScans'), ['user', 'original-pick', 'order']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('expected_quantity,picked_quantity'), ['original-pick', 'item', 3]);
    expect(query.mock.calls.some(([sql])=>/INSERT INTO picking_sessions|UPDATE inventory/.test(sql))).toBe(false);
  });
});
