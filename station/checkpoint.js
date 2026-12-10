import { routes,slotOf } from '../trail/catalog.js';
import { isClosed,minutes } from '../trail/availability.js';

function onTrailMembers(state,route) {
  return Object.values(state.groups)
    .filter(row => row.route === route)
    .reduce((sum,row) => sum+row.members.filter(member => member.state === 'inside').length,0);
}
export function entryReadiness(state,group) {
  const slot=slotOf(group.route,group.slot);
  const timing=minutes(slot,state.minute);
  const waiting=onTrailMembers(state,group.route);
  const remaining=Math.max(0,routes[group.route].limit-waiting);
  const heldNow=group.members.filter(member => member.state === 'held' && state.minute <= slot.last).length;
  const required=heldNow > 0 ? heldNow : group.people;
  if (isClosed(state,group.route)) return { ready:false,reason:'当前关闭',remaining,held:heldNow,inside:waiting };
  if (timing.ended || state.minute > slot.last) return { ready:false,reason:'已过放行时间',remaining,held:heldNow,inside:waiting };
  if (!timing.admission) return { ready:false,reason:'等候放行时段',remaining,held:heldNow,inside:waiting };
  if (remaining < required) return { ready:false,reason:'等候现场归还',remaining,held:heldNow,inside:waiting };
  return { ready:true,reason:'当前可核验',remaining,held:heldNow,inside:waiting };
}
export function returnReadiness(state,group) {
  const deadline=slotOf(group.route,group.slot).end;
  const late=Math.max(0,state.minute-deadline);
  const inside=group.members.filter(member => member.state === 'inside').length;
  const returned=group.members.filter(member => member.state === 'returned').length;
  return { ready:true,reason:late ? '逾期 '+late+' 分钟' : '尚在归还时限内',late,inside,returned };
}
