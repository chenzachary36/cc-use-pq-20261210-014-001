import { routes,labels,slotOf } from '../trail/catalog.js';
import { choices,isClosed } from '../trail/availability.js';
import { groupPhase,memberCounts,publicMember,returnStage } from '../trail/members.js';
import { entryReadiness,returnReadiness } from './checkpoint.js';
import { owned } from './operations.js';
import { integer,lookup } from '../trail/guards.js';

function basic(group,at) {
  const phase=groupPhase(group,at);
  const route=routes[group.route];
  const slot=slotOf(group.route,group.slot);
  return {
    id:group.id,route:group.route,title:route.title,slot:group.slot,
    window:{ start:slot.start,last:slot.last,end:slot.end },
    phase,status:labels[phase] ?? phase,people:group.people,reserved:group.reserved,
    admitted:group.admitted,returned:group.returned,cancelled:group.cancelled,
    returnReason:group.returnReason,
    counts:memberCounts(group,at),returnStage:returnStage(group,at),
  };
}
export function home(state) {
  return { sequence:state.sequence,minute:state.minute,routes:choices(state) };
}
export function visitor(state,id,proof) {
  const group=owned(state,id,proof);
  return {
    sequence:state.sequence,minute:state.minute,...basic(group,state.minute),
    closed:isClosed(state,group.route),notice:state.closures[group.route]?.reason ?? null,
    contact:group.contact,
  };
}
export function desk(state,mode) {
  const groups=Object.values(state.groups).map(group => ({
    ...basic(group,state.minute),contact:group.contact,
    closed:isClosed(state,group.route),readiness:mode === 'entry' ? entryReadiness(state,group):returnReadiness(state,group),
  }));
  // 分批办理后同一预约号可能同时有待放行成员与待归还成员，
  // 因此岗位待办按“是否还有可办理成员”判定，而不是整团单一相位。
  const eligible=groups.filter(row => mode === 'entry'
    ? row.counts.held > 0
    : row.counts.inside > 0);
  return {
    sequence:state.sequence,minute:state.minute,
    eligible,
    routes:choices(state).map(({ id,title,closed }) => ({ id,title,closed })),
  };
}
export function members(state,id) {
  const group=lookup(state.groups,id,'预约');
  const at=state.minute;
  return {
    sequence:state.sequence,minute:at,...basic(group,at),
    contact:group.contact,youngest:group.youngest,
    closed:isClosed(state,group.route),notice:state.closures[group.route]?.reason ?? null,
    admissionNote:group.admissionNote,returnNote:group.returnNote,
    readiness:{ entry:entryReadiness(state,group),return:returnReadiness(state,group) },
    members:group.members.map(member => publicMember(member,group,at)),
  };
}
export function record(state,id) {
  const group=lookup(state.groups,id,'预约');
  return {
    sequence:state.sequence,minute:state.minute,...basic(group,state.minute),
    contact:group.contact,youngest:group.youngest,admissionNote:group.admissionNote,returnNote:group.returnNote,
  };
}
export function evidence(state,{ id,after=0,size=12 }) {
  integer(after,0,state.sequence,'起点');
  integer(size,1,40,'页长');
  if (id) lookup(state.groups,id,'预约');
  const rows=state.events.filter(event => event.sequence > after && (!id || event.id === id));
  const selected=rows.slice(0,size);
  return { sequence:state.sequence,rows:selected,next:rows.length > size ? selected.at(-1).sequence : null };
}
