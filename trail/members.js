import { slotOf } from './catalog.js';
import { verify } from './guards.js';

// 同一预约号下的逐成员席位模型。成员编号在预约内稳定（M1..M6），
// 状态只沿 held -> inside -> returned 前进，整团取消时 held -> cancelled；
// 超过最晚放行时间仍为 held 的成员由投影计为 expired，不就地改写已冻结版本。
export const memberLabels = {
  held:'保有席位',
  inside:'已放行',
  returned:'已归还',
  cancelled:'已取消',
  expired:'过期未入场',
};

export function memberId(index) {
  return 'M'+(index+1);
}

export function createMembers(people) {
  return Array.from({ length:people },(_,index) => ({
    id:memberId(index),
    state:'held',
    admitted:null,
    returned:null,
    cancelled:null,
    admissionNote:null,
    returnNote:null,
    returnReason:null,
  }));
}

export function memberEffective(member,group,at) {
  if (member.state === 'held') {
    const slot=slotOf(group.route,group.slot);
    if (at > slot.last) return 'expired';
  }
  return member.state;
}

export function memberCounts(group,at) {
  const counts={ total:group.members.length, held:0, inside:0, returned:0, cancelled:0, expired:0 };
  for (const member of group.members) counts[memberEffective(member,group,at)] += 1;
  return counts;
}

// 面向旧版整团视图的聚合相位：纯整团办理时与历史 phase 完全一致，
// 出现分批入离后新增 partial（部分归还/部分在途）。
export function groupPhase(group,at) {
  if (group.phase === 'cancelled') return 'cancelled';
  const counts=memberCounts(group,at);
  if (counts.inside > 0) return counts.returned > 0 ? 'partial' : 'inside';
  if (counts.returned > 0) {
    if (counts.held > 0 || counts.expired > 0 || counts.cancelled > 0) return 'partial';
    return 'returned';
  }
  if (counts.cancelled === counts.total && counts.total > 0) return 'cancelled';
  if (counts.held > 0) return 'held';
  return 'expired';
}

// 归还阶段只看“已经入场过”的成员：none 无人归还，partial 有人仍在途，
// full 已入场成员全部归还（尚未到场的 held 席位不受影响）。
export function returnStage(group,at) {
  const counts=memberCounts(group,at);
  const admitted=counts.inside+counts.returned;
  if (counts.returned === 0) return 'none';
  return counts.returned < admitted ? 'partial' : 'full';
}

// 从办理报文中取出成员选择：members 数组或单个 member；
// 都没有时返回 null，调用方走旧版整团路径。
export function selectedMemberIds(raw) {
  let ids=null;
  if (Array.isArray(raw.members)) ids=raw.members;
  else if (typeof raw.member === 'string') ids=[raw.member];
  if (ids === null) return null;
  verify(ids.length >= 1 && ids.length <= 6,'member','请选择要办理的成员',422);
  const unique=[...new Set(ids)];
  verify(unique.length === ids.length,'member','同一成员不能在一笔办理中重复选择',422);
  verify(unique.every(id => typeof id === 'string' && /^M[1-9]\d?$/.test(id)),
    'member','成员编号无效',422);
  return unique;
}

export function membersById(group,ids) {
  return ids.map(id => {
    const member=group.members.find(row => row.id === id);
    verify(member,'member','预约号 '+group.id+' 下没有成员 '+id,404);
    return member;
  });
}

// 成员级办理后回写存储中的聚合相位，供旧版整团动作与原生快照读取。
export function refreshGroup(group,at) {
  if (group.phase === 'cancelled') return;
  const counts=memberCounts(group,at);
  if (counts.inside > 0) {
    group.phase=counts.returned > 0 ? 'partial' : 'inside';
  } else if (counts.returned > 0) {
    group.phase=(counts.held > 0 || counts.expired > 0 || counts.cancelled > 0) ? 'partial' : 'returned';
  } else if (counts.cancelled === counts.total && counts.total > 0) {
    group.phase='cancelled';
  } else if (counts.held > 0) {
    group.phase='held';
  } else {
    group.phase='expired';
  }
}

export function publicMember(member,group,at) {
  const state=memberEffective(member,group,at);
  return {
    id:member.id,
    label:'成员 '+member.id.slice(1),
    state,
    status:memberLabels[state] ?? state,
    admitted:member.admitted,
    returned:member.returned,
    cancelled:member.cancelled,
    reason:member.returnReason,
    note:member.returnNote ?? member.admissionNote,
  };
}
