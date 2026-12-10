import { routes,slotOf } from '../trail/catalog.js';

const membersOf=group => group.members ?? [];
const countState=(group,state) => membersOf(group).filter(member => member.state === state).length;
// 过期是时间投影：存储里仍为 held 但已过最晚放行时间的成员计为过期未入场。
const expiredSeats=(group,at) => membersOf(group)
  .filter(member => member.state === 'held' && at > slotOf(group.route,group.slot).last).length;

function counts(state,rows) {
  const sum=items => items.reduce((total,item) => total+item.people,0);
  const held=rows.reduce((total,group) => total+membersOf(group)
    .filter(member => member.state === 'held' && state.minute <= slotOf(group.route,group.slot).last).length,0);
  const inside=rows.reduce((total,group) => total+countState(group,'inside'),0);
  const returned=rows.reduce((total,group) => total+countState(group,'returned'),0);
  const expired=rows.reduce((total,group) => total+expiredSeats(group,state.minute),0);
  const cancelled=rows.reduce((total,group) => total+countState(group,'cancelled'),0);
  const lateGroups=rows.filter(group => countState(group,'inside') > 0
    && state.minute > slotOf(group.route,group.slot).end);
  const late=lateGroups.reduce((total,group) => total+countState(group,'inside'),0);
  const early=rows.reduce((total,group) => total+membersOf(group)
    .filter(member => member.state === 'returned' && member.returnReason === 'early').length,0);
  return {
    booked:sum(rows),held,inside,returned,
    expired,cancelled,late,lateGroups:lateGroups.length,early,
  };
}
export function overview(state) {
  const values=Object.values(state.groups);
  return {
    sequence:state.sequence,minute:state.minute,totals:counts(state,values),
    routes:Object.entries(routes).map(([id,route]) => ({
      id,title:route.title,closed:state.closures[id]?.closed ?? false,...counts(state,values.filter(group => group.route === id)),
    })),
  };
}
export function pending(state,route) {
  const groups=Object.values(state.groups).filter(group => countState(group,'inside') > 0
    && (!route || group.route === route));
  const rows=groups.map(group => {
    const end=slotOf(group.route,group.slot).end;
    const inside=countState(group,'inside');
    return { id:group.id,title:routes[group.route].title,people:inside,total:group.people,
      returned:countState(group,'returned'),held:countState(group,'held'),
      admitted:group.admitted,end,
      elapsed:state.minute-group.admitted,late:Math.max(0,state.minute-end),closed:state.closures[group.route]?.closed ?? false };
  }).sort((a,b) => Number(b.closed)-Number(a.closed) || b.late-a.late || a.admitted-b.admitted);
  return { sequence:state.sequence,minute:state.minute,rows };
}
export function series(state,route) {
  const records=state.events.filter(event => !route || event.route === route);
  const bins=[];
  let inside=0;
  for (let start=420;start<=state.minute;start+=15) {
    const within=records.filter(event => event.minute >= start && event.minute < start+15);
    const added=within.filter(event => event.action === 'admit').reduce((sum,event) => sum+event.people,0);
    const removed=within.filter(event => event.action === 'return').reduce((sum,event) => sum+event.people,0);
    const previous=inside;
    inside+=added-removed;
    bins.push({ start,added,removed,before:previous,after:inside });
  }
  return { sequence:state.sequence,minute:state.minute,route:route ?? null,bins };
}
const csvValue=value => '"'+String(value ?? '').replaceAll('"','""')+'"';
export function csv(state) {
  const report=overview(state);
  const rows=[
    ['核对版次',report.sequence,'演练分钟',report.minute],
    ['步道','预约人次','预约有效','在途','已归还','提前折返','逾期未归还','过期未放行','取消'],
    ...report.routes.map(row => [row.title,row.booked,row.held,row.inside,row.returned,row.early,row.late,row.expired,row.cancelled]),
  ];
  return '﻿'+rows.map(row => row.map(csvValue).join(',')).join('\r\n')+'\r\n';
}
