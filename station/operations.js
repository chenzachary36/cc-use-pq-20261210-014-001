import { createHash } from 'node:crypto';
import { routes } from '../trail/catalog.js';
import { checkEntry,checkMemberEntry,checkReserve,nextStatus } from '../trail/availability.js';
import { createMembers,membersById,refreshGroup,selectedMemberIds } from '../trail/members.js';
import { integer,lookup,token,verify,words } from '../trail/guards.js';

export const digest=value => createHash('sha256').update(value).digest('hex');
export const empty=() => ({ groups:{},closures:{},sequence:0,minute:420,next:1,events:[] });

export function owned(state,id,proof) {
  const group=lookup(state.groups,id,'预约');
  verify(typeof proof === 'string' && digest(proof) === group.proof,'proof','预约凭证不匹配',403);
  return group;
}

function reserve(state,raw) {
  checkReserve(state,raw);
  const id='T'+String(state.next++).padStart(4,'0');
  const group={
    id,proof:digest(token(raw.proof)),route:raw.route,slot:raw.slot,people:raw.people,
    youngest:raw.youngest,contact:words(raw.contact,'团队简称',40),
    phase:'held',reserved:raw.minute,admitted:null,returned:null,cancelled:null,
    admissionNote:null,returnNote:null,returnReason:null,
    members:createMembers(raw.people),
  };
  state.groups[id]=group;
  return { id:group.id,route:group.route,slot:group.slot,phase:group.phase,people:group.people,
    memberIds:group.members.map(member => member.id),note:null };
}
function cancel(state,raw) {
  const group=owned(state,raw.id,raw.proof);
  verify(nextStatus(group,raw.minute) === 'held','phase','预约已不能取消',409);
  group.phase='cancelled';
  group.cancelled=raw.minute;
  for (const member of group.members) {
    member.state='cancelled';
    member.cancelled=raw.minute;
  }
  return { id:group.id,route:group.route,slot:group.slot,phase:group.phase,people:group.people,
    memberIds:group.members.map(member => member.id),note:null };
}
function admit(state,raw) {
  const group=lookup(state.groups,raw.id,'预约');
  verify(raw.station === 'entry','station','请由入场岗位确认',403);
  const note=words(raw.note,'现场核验说明');
  const ids=selectedMemberIds(raw);
  if (ids !== null) {
    // 逐成员分批放行：每个成员必须仍是保有席位状态，已在场者绝不能重复放行。
    const targets=membersById(group,ids);
    for (const member of targets) {
      verify(member.state === 'held','member-state',
        '成员 '+member.id+' 已放行或已归还，不能重复核验放行',409,{ member:member.id,state:member.state });
    }
    checkMemberEntry(state,group,targets.length,raw.minute);
    for (const member of targets) {
      member.state='inside';
      member.admitted=raw.minute;
      member.admissionNote=note;
    }
    if (group.admitted === null) group.admitted=raw.minute;
    group.admissionNote=note;
    refreshGroup(group,raw.minute);
    return { id:group.id,route:group.route,slot:group.slot,phase:group.phase,people:targets.length,
      memberIds:ids,note };
  }
  // 旧版整团放行：现场人数必须与预约人数一致，整团成员同时转在途。
  verify(group.phase === 'held','phase','预约已办理或取消',409);
  verify(raw.people === group.people,'count','现场人数与预约不一致',409);
  checkEntry(state,group,raw.minute);
  group.phase='inside';
  group.admitted=raw.minute;
  group.admissionNote=note;
  for (const member of group.members) {
    member.state='inside';
    member.admitted=raw.minute;
    member.admissionNote=note;
  }
  return { id:group.id,route:group.route,slot:group.slot,phase:group.phase,people:group.people,
    memberIds:group.members.map(member => member.id),note };
}
function returnGroup(state,raw) {
  const group=lookup(state.groups,raw.id,'预约');
  verify(raw.station === 'return','station','请由归还岗位确认',403);
  verify(['normal','early'].includes(raw.reason),'reason','请选择归还情形');
  const note=words(raw.note,'归还现场说明');
  const ids=selectedMemberIds(raw);
  if (ids !== null) {
    // 逐成员归还：只有已放行且未归还的成员可办理；未到场成员不能被同行者代取消。
    const targets=membersById(group,ids);
    for (const member of targets) {
      verify(member.state === 'inside','member-state',
        '成员 '+member.id+' 尚未入场或已经归还，不能办理归还',409,{ member:member.id,state:member.state });
    }
    for (const member of targets) {
      member.state='returned';
      member.returned=raw.minute;
      member.returnReason=raw.reason;
      member.returnNote=note;
    }
    group.returned=raw.minute;
    group.returnReason=raw.reason;
    group.returnNote=note;
    refreshGroup(group,raw.minute);
    return { id:group.id,route:group.route,slot:group.slot,phase:group.phase,people:targets.length,
      memberIds:ids,note };
  }
  // 旧版整团归还：须确认全部人员，整团成员同时转已归还。
  verify(group.phase === 'inside','phase','尚未入场或已经归还',409);
  verify(raw.people === group.people,'count','须确认全部人员归还',409);
  group.phase='returned';
  group.returned=raw.minute;
  group.returnReason=raw.reason;
  group.returnNote=note;
  for (const member of group.members) {
    member.state='returned';
    member.returned=raw.minute;
    member.returnReason=raw.reason;
    member.returnNote=note;
  }
  return { id:group.id,route:group.route,slot:group.slot,phase:group.phase,people:group.people,
    memberIds:group.members.map(member => member.id),note };
}
function alert(state,raw) {
  lookup(routes,raw.route,'步道');
  verify(raw.station === 'control','station','仅运营岗可调整开放状态',403);
  verify(typeof raw.closed === 'boolean','closure','请选择开放状态');
  const previous=state.closures[raw.route]?.closed ?? false;
  verify(previous !== raw.closed,'phase','步道已是这个状态',409);
  state.closures[raw.route]={ closed:raw.closed,minute:raw.minute,reason:words(raw.note,'开放说明') };
  return { route:raw.route,id:null,slot:null,phase:raw.closed ? 'closed':'open',people:0,memberIds:null,note:null };
}
function tick(state,raw) {
  verify(raw.station === 'control','station','仅运营岗可推进演练时钟',403);
  return { route:null,id:null,slot:null,phase:'clock',people:0,memberIds:null,note:null };
}
const handlers={ reserve,cancel,admit,return:returnGroup,alert,tick };

export function transition(before,raw) {
  verify(raw.sequence === before.sequence,'stale','现场状态已更新，请刷新',409,{ sequence:before.sequence });
  integer(raw.minute,before.minute,1440,'演练分钟');
  const handler=lookup(handlers,raw.action,'办理动作');
  const state=structuredClone(before);
  const item=handler(state,raw);
  state.minute=raw.minute;
  const sequence=++state.sequence;
  state.events.push({
    sequence,action:raw.action,id:item.id,route:item.route,slot:item.slot ?? null,
    phase:item.phase,people:item.people,members:item.memberIds ?? null,minute:raw.minute,
    station:raw.station ?? 'visitor',
    note:raw.action === 'alert' ? state.closures[item.route].reason : (item.note ?? null),
  });
  return { state,receipt:{ sequence,id:item.id,phase:item.phase,people:item.people,
    members:item.memberIds ?? null,minute:raw.minute } };
}
