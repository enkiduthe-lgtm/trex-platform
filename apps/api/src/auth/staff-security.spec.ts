import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ConflictException } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { CreateStaffUserDto } from './dto/create-staff-user.dto';
import { ResetStaffPasswordDto } from './dto/reset-staff-password.dto';
import { REQUIRED_ROLES } from './roles.decorator';
import { Roles } from './roles';
import { RolesGuard } from './roles.guard';

const request = { user: { id: 'owner' } } as never;
describe('Staff security', () => {
  it('requires shipping approval for a single-order carrier synchronization',async()=>{
    const context={getHandler:()=>undefined,getClass:()=>undefined,switchToHttp:()=>({getRequest:()=>({user:{id:'staff',role:'ADMIN'},method:'POST',path:'/V1/ADMIN/ORDERS/selected/SHIPMENT/SYNC/'})})} as never;
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[{grants:['SHIPPING.VIEW','SHIPPING.CREATE']}]});
    const guard=new RolesGuard({getAllAndOverride:()=>[Roles.SUPER_ADMIN,Roles.ADMIN]} as never,{query} as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');
    query.mockResolvedValue({rowCount:1,rows:[{grants:['SHIPPING.VIEW','SHIPPING.APPROVE']}]});
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it.each(['/v1/admin/finance/transfers/','/V1/ADMIN/FINANCE/TRANSFERS/','/v1/admin/finance/transfers/IDEMPOTENT/'])('retains finance approval for normalized route %s',async path=>{
    const context={getHandler:()=>undefined,getClass:()=>undefined,switchToHttp:()=>({getRequest:()=>({user:{id:'staff',role:'ADMIN'},method:'POST',path})})} as never;
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[{grants:['FINANCE.VIEW','FINANCE.CREATE']}]});const guard=new RolesGuard({getAllAndOverride:()=>[Roles.SUPER_ADMIN]} as never,{query} as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');query.mockResolvedValue({rowCount:1,rows:[{grants:['FINANCE.VIEW','FINANCE.APPROVE']}]});await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it('retains the additional shipping approval check for a normalized manual order status route',async()=>{
    const context={getHandler:()=>undefined,getClass:()=>undefined,switchToHttp:()=>({getRequest:()=>({user:{id:'staff',role:'ADMIN'},method:'PATCH',path:'/V1/ADMIN/ORDERS/example/STATUS/',body:{status:'DELIVERED'}})})} as never;
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[{grants:['ORDERS.VIEW','ORDERS.APPROVE']}]});const guard=new RolesGuard({getAllAndOverride:()=>[Roles.SUPER_ADMIN]} as never,{query} as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');query.mockResolvedValue({rowCount:1,rows:[{grants:['ORDERS.VIEW','ORDERS.APPROVE','SHIPPING.VIEW','SHIPPING.APPROVE']}]});await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it('requires finance edit permission for the PayTR rate setting',async()=>{
    const context={getHandler:()=>undefined,getClass:()=>undefined,switchToHttp:()=>({getRequest:()=>({user:{id:'staff',role:'ADMIN'},method:'POST',path:'/v1/admin/finance/paytr/settings'})})} as never;
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[{grants:['FINANCE.VIEW','FINANCE.CREATE']}]});const guard=new RolesGuard({getAllAndOverride:()=>[Roles.SUPER_ADMIN]} as never,{query} as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');query.mockResolvedValue({rowCount:1,rows:[{grants:['FINANCE.VIEW','FINANCE.EDIT']}]});await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it.each(['activate','pause'])('separates campaign creation from %s approval',async action=>{
    const context={getHandler:()=>undefined,getClass:()=>undefined,switchToHttp:()=>({getRequest:()=>({user:{id:'staff',role:'ADMIN'},method:'POST',path:'/v1/admin/campaigns/id/'+action})})} as never;
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[{grants:['CAMPAIGNS.VIEW','CAMPAIGNS.CREATE']}]});const guard=new RolesGuard({getAllAndOverride:()=>[Roles.ADMIN]} as never,{query} as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');query.mockResolvedValue({rowCount:1,rows:[{grants:['CAMPAIGNS.VIEW','CAMPAIGNS.APPROVE']}]});await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it.each(['/v1/admin/finance/transfers','/v1/admin/finance/transfers/idempotent'])('requires finance approval for %s',async path=>{
    const context={getHandler:()=>undefined,getClass:()=>undefined,switchToHttp:()=>({getRequest:()=>({user:{id:'staff',role:'ADMIN'},method:'POST',path})})} as never;
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[{grants:['FINANCE.VIEW','FINANCE.CREATE']}]});
    const guard=new RolesGuard({getAllAndOverride:()=>[Roles.SUPER_ADMIN]} as never,{query} as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');
    query.mockResolvedValue({rowCount:1,rows:[{grants:['FINANCE.VIEW','FINANCE.APPROVE']}]});
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it('limits the dealer payout account picker to managers with approval and view grants', async () => {
    const context = {
      getHandler: () => undefined, getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => ({
        user: { id: 'staff', role: 'ADMIN' }, method: 'GET', path: '/v1/admin/dealer-payouts/payment-accounts',
      }) }),
    } as never;
    const query = jest.fn().mockResolvedValue({ rowCount: 1, rows: [{ grants: ['COMMISSIONS.VIEW'] }] });
    const guard = new RolesGuard({ getAllAndOverride: () => [Roles.ADMIN] } as never, { query } as never);
    await expect(guard.canActivate(context)).rejects.toThrow('Yetki Verilmemiş');
    query.mockResolvedValue({ rowCount: 1, rows: [{ grants: ['COMMISSIONS.VIEW', 'COMMISSIONS.APPROVE'] }] });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it.each(['SUPER_ADMIN', 'ADMIN'])('accepts staff role %s', role => {
    expect(validateSync(plainToInstance(CreateStaffUserDto, { email: 'staff@example.com', password: 'long-password-123', role }))).toHaveLength(0);
  });
  it.each(['WAREHOUSE', 'FINANCE', 'DEALER', 'CUSTOMER', 'UNKNOWN', null])('rejects role %s', role => {
    expect(validateSync(plainToInstance(CreateStaffUserDto, { email: 'staff@example.com', password: 'long-password-123', role })).some(error => error.property === 'role')).toBe(true);
  });
  it('requires a sufficiently long replacement password', () => {
    expect(validateSync(plainToInstance(ResetStaffPasswordDto, { password: 'short' })).some(error => error.property === 'password')).toBe(true);
    expect(validateSync(plainToInstance(ResetStaffPasswordDto, { password: 'long-password-123' }))).toHaveLength(0);
  });
  it.each(['staff', 'createStaff', 'updateStaff', 'resetStaffPassword'] as const)('limits %s to the owner role', method => {
    expect(Reflect.getMetadata(REQUIRED_ROLES, AdminController.prototype[method])).toEqual([Roles.SUPER_ADMIN]);
  });
  function setup(query: jest.Mock) {
    const transaction = jest.fn(async work => work({ query }));
    const db = { query: jest.fn(), transaction };
    return { controller: new AdminController(db as never), db, transaction };
  }
  it('deactivation revokes old sessions and audits in one transaction', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'staff' }] }).mockResolvedValue({ rows: [] });
    const s = setup(query);
    await expect(s.controller.updateStaff('staff', { isActive: false }, request)).resolves.toEqual({ id: 'staff' });
    expect(s.transaction).toHaveBeenCalledTimes(1);
    expect(s.db.query).not.toHaveBeenCalled();
    expect(query.mock.calls[1]).toEqual(['UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', ['staff']]);
    expect(query.mock.calls[2][1]).toEqual(['owner', 'staff.deactivated', 'user', 'staff']);
  });
  it('activation does not restore revoked sessions', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'staff' }] }).mockResolvedValue({ rows: [] });
    await setup(query).controller.updateStaff('staff', { isActive: true }, request);
    expect(query.mock.calls).toHaveLength(2);
    expect(query.mock.calls[1][1]).toEqual(['owner', 'staff.activated', 'user', 'staff']);
  });
  it('missing or protected account stops before session or audit changes', async () => {
    const query = jest.fn().mockResolvedValue({ rowCount: 0, rows: [] });
    await expect(setup(query).controller.updateStaff('owner', { isActive: false }, request)).rejects.toBeInstanceOf(ConflictException);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain("role IN ('ADMIN','WAREHOUSE','FINANCE')");
  });
  it('audit failure fails the transaction instead of reporting success', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'staff' }] }).mockRejectedValueOnce(new Error('audit failed'));
    await expect(setup(query).controller.updateStaff('staff', { isActive: true }, request)).rejects.toThrow('audit failed');
  });
  it('resets a staff password, revokes sessions, and records the action', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'staff' }] }).mockResolvedValue({ rows: [] });
    const s = setup(query);
    await expect(s.controller.resetStaffPassword('staff', { password: 'long-password-123' }, request)).resolves.toEqual({ id: 'staff' });
    expect(query.mock.calls[0][0]).toContain('UPDATE users SET password_hash=$1');
    expect(query.mock.calls[1]).toEqual(['UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', ['staff']]);
    expect(query.mock.calls[2][1]).toEqual(['owner', 'staff.password.reset', 'user', 'staff']);
  });
});
