import { box,button,clock,el,label,metric,pick,status } from './elements.js';
import { params,read } from './channel.js';

// 逐成员席位的可复用流程：入场台与归还台以交互模式挂载，
// 原号页面与访客凭证以只读模式挂载。本模块只在选中具体预约号后动态加载，
// 岗位首屏不会下载它，也不会提前请求 /api/members。
const stageText={ none:'尚无成员归还', partial:'部分归还', full:'已入场成员全部归还' };
const reasonText={ normal:'正常归还', early:'提前折返' };

async function fetchRoster(id,version,signal) {
  const query={ id };
  if (version !== undefined && version !== null && version !== '') query.version=version;
  return read('members?'+params(query),{ signal });
}

function chip(member) {
  return el('span',{ class:'chip chip-'+member.state,'data-member-state':member.state },member.status);
}

function memberTable(data,mode,submit) {
  const interactive=mode === 'entry' || mode === 'return';
  const headings=['成员','当前状态','入场时点','归还时点','情形与说明'];
  if (interactive) headings.push('选择','办理');
  const rows=data.members.map(member => {
    const row=el('tr',{ 'data-member-row':member.id });
    row.append(el('td',{},el('strong',{},member.id),el('span',{ class:'muted' },' '+member.label)));
    row.append(el('td',{},chip(member)));
    row.append(el('td',{},clock(member.admitted)));
    row.append(el('td',{},clock(member.returned)));
    row.append(el('td',{ class:'note-cell' },member.reason ? reasonText[member.reason] ?? member.reason : '—',
      member.note ? el('p',{ class:'muted member-note',title:member.note },member.note) : null));
    if (!interactive) return row;
    const eligible=mode === 'entry' ? member.state === 'held' : member.state === 'inside';
    if (eligible) {
      const checkbox=el('input',{ type:'checkbox',name:'memberIds',value:member.id,
        'aria-label':'选择成员 '+member.id });
      const action=button((mode === 'entry' ? '放行 ' : '归还 ')+member.id);
      action.type='button';
      action.addEventListener('click',() => submit([member.id]));
      row.append(el('td',{},checkbox));
      row.append(el('td',{},action));
    } else {
      row.append(el('td',{ class:'muted' },'—'));
      row.append(el('td',{ class:'muted' },mode === 'entry' ? '无需放行' : '不可归还'));
    }
    return row;
  });
  return el('div',{ class:'table-scroll',role:'region','aria-label':'逐成员席位表',tabindex:0 },
    el('table',{},el('caption',{},'逐成员席位 · '+data.id),
      el('thead',{},el('tr',{},headings.map(text => el('th',{ scope:'col' },text)))),
      el('tbody',{},rows)));
}

function batchForm(data,mode,onSend) {
  const minute=box('minute',data.minute,{ type:'number',min:data.minute,max:1440,required:true,step:1,
    'aria-label':'本批办理分钟' });
  const note=box('note',mode === 'return' ? '归还台逐成员确认' : '入场台逐成员核验',
    { required:true,maxlength:160,'aria-label':'本批现场说明' });
  const fields=[label('办理分钟',minute),label('现场说明',note)];
  let reason=null;
  if (mode === 'return') {
    reason=pick('reason',[['normal','正常归还'],['early','提前折返']],'normal');
    reason.setAttribute('aria-label','本批归还情形');
    fields.push(label('归还情形',reason));
  }
  const go=button(mode === 'entry' ? '确认分批放行' : '确认归还选中成员','submit');
  const feedback=el('p',{ role:'alert',class:'notice',hidden:true });
  const form=el('form',{ class:'member-form' },fields,el('div',{ class:'row' },go),feedback);
  let locked=false;
  async function run(ids) {
    if (locked) return;
    const at=Number(minute.value);
    if (!Number.isSafeInteger(at) || at < data.minute || at > 1440) {
      feedback.textContent='办理分钟需不早于现场时钟 '+clock(data.minute)+'。';
      feedback.hidden=false;
      return;
    }
    const text=note.value.trim() || (mode === 'return' ? '归还台逐成员确认' : '入场台逐成员核验');
    locked=true;
    form.querySelectorAll('button,input,select').forEach(control => { control.disabled=true; });
    feedback.hidden=true;
    try {
      await onSend(ids,{ minute:at,note:text,...(reason ? { reason:reason.value }: {}) });
    } finally {
      locked=false;
      form.querySelectorAll('button,input,select').forEach(control => { control.disabled=false; });
    }
  }
  form.addEventListener('submit',event => {
    event.preventDefault();
    // 勾选框位于同一席位面板的表格中，不是 form 的后代，按面板范围收集。
    const scope=form.closest('.member-desk') ?? form.ownerDocument;
    const checked=[...scope.querySelectorAll('input[name=memberIds]:checked')].map(input => input.value);
    if (!checked.length) {
      feedback.textContent='请先勾选本批办理的成员；也可使用成员行内按钮逐人办理。';
      feedback.hidden=false;
      return;
    }
    run(checked);
  });
  return { form,run };
}

function renderBody(data,mode,send) {
  const c=data.counts;
  const body=el('div',{});
  body.append(el('h3',{},mode === 'entry' ? '逐成员入场核验' : mode === 'return' ? '逐成员归还核验' : '逐成员席位与轨迹'));
  body.append(metric([
    ['保有席位',c.held],['已放行',c.inside],['已归还',c.returned],
    ['过期未入场',c.expired],['已取消',c.cancelled],['归还阶段',stageText[data.returnStage] ?? '—'],
  ]));
  if (data.closed) body.append(status('步道当前关闭，入场暂停；已在场成员仍可在归还台办理。',true));
  let controller=null;
  body.append(memberTable(data,mode,ids => controller?.run(ids)));
  if (mode === 'entry' || mode === 'return') {
    controller=batchForm(data,mode,(ids,values) => send({
      action:mode === 'entry' ? 'admit' : 'return',
      station:mode,id:data.id,sequence:data.sequence,
      minute:values.minute,note:values.note,
      ...(values.reason ? { reason:values.reason }: {}),
      members:ids,
    }));
    body.append(controller.form);
  } else {
    body.append(el('p',{ class:'muted' },'各成员状态以第 '+data.sequence+' 版为准；展开原据可查每一笔入离场。'));
  }
  return body;
}

function shell(host,attr,id) {
  const root=el('section',{ class:'member-desk',[attr]:id });
  root.append(el('p',{ class:'muted' },'正在加载逐成员席位…'));
  host.replaceChildren(root);
  return root;
}

export async function mountMemberDesk(host,options) {
  const { id,mode='entry',signal,send }=options;
  const root=shell(host,'data-member-desk',id);
  try {
    const data=await fetchRoster(id,undefined,signal);
    if (signal?.aborted || !root.isConnected) return;
    root.replaceChildren(renderBody(data,mode,send));
  } catch (error) {
    if (!signal?.aborted && root.isConnected) root.replaceChildren(status(error.message,true));
  }
}

export async function mountMemberRecord(host,options) {
  const { id,version,signal }=options;
  const root=shell(host,'data-member-roster',id);
  try {
    const data=await fetchRoster(id,version,signal);
    if (signal?.aborted || !root.isConnected) return;
    root.replaceChildren(renderBody(data,'view',null));
  } catch (error) {
    if (!signal?.aborted && root.isConnected) root.replaceChildren(status(error.message,true));
  }
}
