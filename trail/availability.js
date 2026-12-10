import { routes,slotOf } from './catalog.js';
import { integer,lookup,verify } from './guards.js';

export function minutes(slot,at) {
  return {
    reservable:at <= slot.last,
    admission:at >= slot.start && at <= slot.last,
    ended:at > slot.end,
  };
}
export function currentHold(group,at) {
  const slot=slotOf(group.route,group.slot);
  return group.phase === 'held' && at <= slot.last;
}
export function occupied(group,at) {
  return group.phase === 'inside' || currentHold(group,at);
}
export function isClosed(state,route) {
  lookup(routes,route,'步道');
  return state.closures[route]?.closed ?? false;
}
// 现场实际占用：只数状态为 inside 的成员（已放行且未确认归还）。
export function memberOnTrail(state,route) {
  return Object.values(state.groups)
    .filter(group => group.route === route)
    .reduce((sum,group) => sum+group.members.filter(member => member.state === 'inside').length,0);
}
// 仍保有预约时段席位：held 且尚未过最晚放行时间的成员。
export function memberWaiting(state,route,slotId,at) {
  return Object.values(state.groups)
    .filter(group => group.route === route && group.slot === slotId)
    .reduce((sum,group) => sum+group.members
      .filter(member => member.state === 'held' && at <= slotOf(group.route,group.slot).last).length,0);
}
export function headcount(state,route,slot,at=state.minute) {
  const waiting=memberWaiting(state,route,slot,at);
  const onTrail=memberOnTrail(state,route);
  return { waiting,onTrail,remaining:Math.max(0,routes[route].limit-waiting-onTrail) };
}
export function choices(state) {
  return Object.entries(routes).map(([id,route]) => {
    const closed=isClosed(state,id);
    return {
      id,title:route.title,age:route.age,limit:route.limit,briefing:route.briefing,closed,
      notice:state.closures[id]?.reason ?? null,
      slots:route.slots.map(slot => ({
        ...slot,...headcount(state,id,slot.id),available:!closed && minutes(slot,state.minute).reservable,
      })),
    };
  });
}
export function checkReserve(state,raw) {
  const route=lookup(routes,raw.route,'步道');
  const slot=slotOf(raw.route,raw.slot);
  verify(slot,'slot','请选择有效预约时段',404);
  const people=integer(raw.people,1,6,'团队人数');
  integer(raw.youngest,0,120,'最低年龄');
  verify(raw.youngest >= route.age,'age','成员不满足本演练步道年龄要求');
  verify(raw.confirmed === true,'briefing','请确认开放和安全告知');
  verify(!isClosed(state,raw.route),'closure','步道暂缓预约',409);
  verify(minutes(slot,raw.minute).reservable,'late','预约时段已过',409);
  const now=headcount(state,raw.route,raw.slot,raw.minute);
  verify(people <= now.remaining,'capacity','当前剩余名额不足',409,now);
}
export function checkEntry(state,group,at) {
  const slot=slotOf(group.route,group.slot);
  verify(minutes(slot,at).admission,'window','不在可放行的预约时间',409);
  verify(!isClosed(state,group.route),'closure','当前步道关闭，暂缓进入',409);
  const { onTrail }=headcount(state,group.route,group.slot,at);
  verify(onTrail+group.people <= routes[group.route].limit,'capacity','仍有在途人员，请等归还后办理',409);
}
// 逐成员分批放行时，按本批人数核对现场容量；成员自身的 held 席位不计入在途。
export function checkMemberEntry(state,group,count,at) {
  const slot=slotOf(group.route,group.slot);
  verify(minutes(slot,at).admission,'window','不在可放行的预约时间',409);
  verify(!isClosed(state,group.route),'closure','当前步道关闭，暂缓进入',409);
  const onTrail=memberOnTrail(state,group.route);
  verify(onTrail+count <= routes[group.route].limit,'capacity','现场容量不足，请等归还后再放行',409,
    { onTrail,limit:routes[group.route].limit,remaining:Math.max(0,routes[group.route].limit-onTrail) });
}
export function nextStatus(group,at) {
  if (group.phase === 'held' && !currentHold(group,at)) return 'expired';
  return group.phase;
}
