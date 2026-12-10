import { OrdersService } from './orders.service';

function ordersWithNote(admin_note:string|null){
  const query=jest.fn().mockResolvedValueOnce({rows:[{id:'order',admin_note}]});
  const transaction=jest.fn(async work=>work({query}));
  return {query,service:new OrdersService({transaction} as never)};
}

describe('Order description edits',()=>{
  it('adds a description to an order with no note',async()=>{
    const {query,service}=ordersWithNote(null);
    query.mockResolvedValueOnce({rows:[{id:'order',admin_note:'Kapıdan teslim'}]}).mockResolvedValueOnce({});
    await expect(service.updateNote('order',' Kapıdan teslim ','staff',null)).resolves.toEqual({id:'order',admin_note:'Kapıdan teslim'});
    expect(query.mock.calls[1][1]).toEqual(['Kapıdan teslim','order']);
    expect(query.mock.calls[2][1][1]).toBe('order.admin_note.updated');
  });
  it('protects a newer description from being overwritten by an older editor',async()=>{
    const {query,service}=ordersWithNote('Güncel açıklama');
    await expect(service.updateNote('order','Eski taslak','staff','Önceki açıklama')).rejects.toThrow('başka bir işlemde değişti');
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('returns the current description if the same save is retried',async()=>{
    const {query,service}=ordersWithNote('Kaydedildi');
    await expect(service.updateNote('order','Kaydedildi','staff',null)).resolves.toEqual({id:'order',admin_note:'Kaydedildi'});
    expect(query).toHaveBeenCalledTimes(1);
  });
});
