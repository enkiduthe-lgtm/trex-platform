import { ReturnsService } from './returns.service';

describe('ReturnsService', () => {
  it('shows the latest audited operation with each return in the admin queue', async () => {
    const query=jest.fn().mockResolvedValue({rows:[{id:'return-1',last_action:'return.received'}]});
    await expect(new ReturnsService({query} as never).listAdmin()).resolves.toEqual([{id:'return-1',last_action:'return.received'}]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("entity_type='return'"), [null, null, null, null, 100]);
  });
  it('rejects a return whose quantity exceeds the ordered quantity', async () => {
    const client = { query: jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ status: "DELIVERED" }] }).mockResolvedValueOnce({ rows: [{ quantity: 1 }] }) };
    const db = { transaction: jest.fn((work) => work(client)) };
    await expect(new ReturnsService(db as never).request({ orderId: 'order', contactEmail: 'buyer@example.com', reason: 'Test', items: [{ orderItemId: 'item', quantity: 2 }] })).rejects.toThrow('İade miktarı sipariş miktarını aşıyor');
  });

  it.each([2,3,5])('restocks a sellable %i-unit dealer pack on the main product', async size => {
    const client = { query: jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ order_id: 'order' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'warehouse' }] })
      .mockResolvedValueOnce({ rows: [{ return_item_id: 'return-item', product_id: 'product', quantity: size, ordered_quantity: size * 2, inspected_quantity: '0' }] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }) };
    const db = { transaction: jest.fn((work) => work(client)) };
    await expect(new ReturnsService(db as never).inspect('return', { warehouseId: 'warehouse', disposition: 'SELLABLE', notes: 'Uygun' }, 'user')).resolves.toEqual({ returnId: 'return', status: 'INSPECTED', dispositions: [{ returnItemId: 'return-item', disposition: 'SELLABLE' }] });
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('physical_quantity=inventory.physical_quantity+EXCLUDED.physical_quantity'), ['product', 'warehouse', size]);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_movements'), ['product', 'warehouse', 'RECEIPT', size, 'return', 'user']);
  });

  it('prevents a legacy return from restocking more than the remaining order units', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({rowCount:1, rows:[{order_id:'order'}]})
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rows:[{return_item_id:'item', product_id:'product', quantity:5, ordered_quantity:10, inspected_quantity:'6'}]});
    const service = new ReturnsService({transaction:(work:Function)=>work({query})} as never);
    await expect(service.inspect('return',{warehouseId:'warehouse',disposition:'SELLABLE'},'user')).rejects.toThrow('kalan sipariş adedini aşıyor');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('uses each item disposition when recording a mixed return', async () => {
    const client = { query: jest.fn((sql: string) => {
      if (sql.includes("UPDATE returns SET status='INSPECTED'")) return Promise.resolve({ rowCount: 1, rows: [{ order_id: 'order' }] });
      if (sql.includes('SELECT id FROM warehouses')) return Promise.resolve({ rowCount: 1, rows: [{ id: 'warehouse' }] });
      if (sql.includes('SELECT ri.id AS return_item_id')) return Promise.resolve({ rows: [
        { return_item_id: 'sellable', product_id: 'tea-1', quantity: 1, ordered_quantity: 1, inspected_quantity: '0' },
        { return_item_id: 'damaged', product_id: 'tea-2', quantity: 2, ordered_quantity: 2, inspected_quantity: '0' },
      ] });
      return Promise.resolve({ rows: [] });
    }) };
    const db = { transaction: jest.fn((work) => work(client)) };
    await new ReturnsService(db as never).inspect('return', {
      warehouseId: 'warehouse',
      items: [
        { returnItemId: 'sellable', disposition: 'SELLABLE' },
        { returnItemId: 'damaged', disposition: 'DAMAGED' },
      ],
    }, 'user');
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_movements'), ['tea-1', 'warehouse', 'RECEIPT', 1, 'return', 'user']);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_movements'), ['tea-2', 'warehouse', 'RETURN_DAMAGED', 0, 'return', 'user']);
  });
});
