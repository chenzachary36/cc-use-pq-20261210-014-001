import { routes,slotOf } from '../trail/catalog.js';

// A frozen inspection checks capacity and abandoned reservations separately.
// 所有计数都落到成员：同一预约号内可同时存在保有席位、在途、已归还与过期成员。
function intervalRows(appointments,slot,at) {
  const sum=rows => rows.reduce((total,row) => total+row.people,0);
  const seats=(row,predicate) => row.members.filter(predicate).length;
  const assigned=appointments.filter(row => row.slot === slot.id);
  return {
    id:slot.id,start:slot.start,last:slot.last,end:slot.end,
    reserved:sum(assigned),
    valid:assigned.reduce((total,row) => total+seats(row,m => m.state === 'held' && at <= slot.last),0),
    entered:assigned.reduce((total,row) => total+seats(row,m => m.admitted !== null),0),
    exited:assigned.reduce((total,row) => total+seats(row,m => m.returned !== null),0),
    outstanding:assigned.reduce((total,row) => total+seats(row,m => m.admitted !== null && m.returned === null),0),
    expired:assigned.reduce((total,row) => total+seats(row,m => m.state === 'held' && at > slot.last),0),
    cancelled:assigned.reduce((total,row) => total+seats(row,m => m.state === 'cancelled'),0),
  };
}
function reconcile(state,id) {
  const groups=Object.values(state.groups).filter(row => row.route === id);
  const movements=state.events.filter(row => row.route === id && ['admit','return'].includes(row.action));
  let running=0;
  let peak=0;
  const entries=[];
  for (const event of movements) {
    running+=event.action === 'admit' ? event.people:-event.people;
    peak=Math.max(peak,running);
    entries.push({ sequence:event.sequence,id:event.id,minute:event.minute,people:event.people,
      members:event.members ?? null,action:event.action,running });
  }
  const stillInside=groups.reduce((sum,row) => sum+row.members.filter(member => member.state === 'inside').length,0);
  // 超时归还按每一笔归还原据统计，分批归还会产生多条记录。
  const returnedLate=movements.filter(event => event.action === 'return')
    .map(event => {
      const slot=slotOf(id,event.slot);
      if (!slot) return null;
      return { id:event.id,people:event.people,delay:Math.max(0,event.minute-slot.end) };
    })
    .filter(row => row && row.delay > 0);
  const partialGroups=groups.filter(row => {
    const returned=row.members.filter(m => m.state === 'returned').length;
    const inside=row.members.filter(m => m.state === 'inside').length;
    return returned > 0 && inside > 0;
  }).map(row => ({ id:row.id,returned:row.members.filter(m => m.state === 'returned').length,
    inside:row.members.filter(m => m.state === 'inside').length,held:row.members.filter(m => m.state === 'held').length }));
  const fullReturned=groups.filter(row => row.members.every(member => member.state === 'returned')).map(row => row.id);
  return { id,title:routes[id].title,stillInside,running,peak,consistent:stillInside === running,
    returnedLate,partialGroups,fullReturned,slots:routes[id].slots.map(slot => intervalRows(groups,slot,state.minute)),entries };
}
export function reconciliation(state,route) {
  const ids=route ? [route]:Object.keys(routes);
  return { sequence:state.sequence,minute:state.minute,routes:ids.map(id => reconcile(state,id)) };
}
