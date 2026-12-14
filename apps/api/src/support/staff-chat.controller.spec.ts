import type { DatabaseService } from '../database/database.service';
import { Roles } from '../auth/roles';
import { StaffChatController } from './staff-chat.controller';

describe('StaffChatController team room', () => {
  const manager = {user:{id:'manager',role:Roles.SUPER_ADMIN}} as Parameters<StaffChatController['sendTeam']>[0];
  const admin = {user:{id:'admin',role:Roles.ADMIN}} as Parameters<StaffChatController['sendTeam']>[0];
  const first = '10000000-0000-4000-8000-000000000001';
  const second = '10000000-0000-4000-8000-000000000002';

  function setup() {
    const messages = new Map<string,{id:string;body:string;sender:string}>();
    const query=jest.fn(async (sql:string, [id,sender,body]:string[])=>{
      if(sql.includes('INSERT INTO staff_team_messages')){
        if(messages.has(id))return {rowCount:0};
        messages.set(id,{id,sender,body});
        return {rowCount:1};
      }
      if(sql.includes('SELECT 1 FROM staff_team_messages')){
        const existing=messages.get(id);
        return {rowCount:Number(existing?.sender===sender&&existing?.body===body)};
      }
      if(sql.includes('FROM staff_team_messages')){
        return {rows:[...messages.values()].map(message=>({...message,own:message.sender===id}))};
      }
      throw new Error('Unexpected query');
    });
    return new StaffChatController({query} as unknown as DatabaseService);
  }

  it('accepts simultaneous posts from both roles and returns them in one room', async()=>{
    const chat=setup();
    await Promise.all([chat.sendTeam(manager,first,'Depo hazır'),chat.sendTeam(admin,second,'Kontrol edildi')]);
    await expect(chat.team(manager)).resolves.toMatchObject({
      id:'team',messages:[{id:first,own:true},{id:second,own:false}],
    });
    await expect(chat.team(admin)).resolves.toMatchObject({
      id:'team',messages:[{id:first,own:false},{id:second,own:true}],
    });
  });

  it('recognizes a retry without posting twice and rejects a different sender', async()=>{
    const chat=setup();
    await chat.sendTeam(manager,first,'Depo hazır');
    await expect(chat.sendTeam(manager,first,' Depo hazır ')).resolves.toEqual({id:first});
    await expect(chat.sendTeam(admin,first,'Depo hazır')).rejects.toThrow('Mesaj kimliği doğrulanamadı');
    await expect(chat.team(admin)).resolves.toMatchObject({messages:[{id:first,own:false}]});
  });
});
