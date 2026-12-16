// Attach once per turn. Only the trusted host may supply frames.
export function deliveryView(root,labels={}){
  const element=(tag,text='')=>{
    const el=document.createElement(tag);
    el.textContent=text;
    return el;
  };
  const status=element('p','正在核对问题和授权');
  status.setAttribute('role','status');
  const grid=element('div'),detail=element('section'),summary=element('section');
  root.replaceChildren(status,grid,detail,summary);
  let current,closed=false;
  function render(columns,rows,ratio=false){
    const table=element('table');
    const head=table.createTHead().insertRow();
    for(const k of columns)head.append(element('th',Object.hasOwn(labels,k)?labels[k]:k));
    const body=table.createTBody();
    for(const values of rows){
      const tr=body.insertRow();
      values.forEach((v,i)=>{
        tr.insertCell().textContent=v==null?'未知':ratio&&i===columns.length-1?
          (100*v).toFixed(2)+'%':typeof v==='object'?JSON.stringify(v):String(v);
      });
    }
    return table;
  }
  return frame=>{
    if(closed)throw Error('CLOSED_VIEW');
    if(frame.kind==='question'){
      if(current)throw Error('STALE_FRAME');
      status.textContent=frame.question;
      closed=true;
      return;
    }
    if(frame.kind==='table'&&!current){
      current=structuredClone(frame.answer);
      const {columns,table,shown,total}=current;
      status.textContent='已显示 '+shown+' / '+total+' 行，正在核验摘要';
      grid.append(render(columns,table,true));
      return;
    }
    if(!current||current.ref!==(frame.ref??frame.answer?.ref))throw Error('STALE_FRAME');
    if(frame.kind==='detail'){
      const {row,members}=frame.detail;
      const keys=current.table[row].slice(1,-5).join(' · ');
      const button=element('button','查看明细 · '+members.length);
      const cols=[...new Set(members.flatMap(m=>Object.keys(m)))];
      const panel=element('article');
      panel.append(element('h3',keys),render(cols,members.map(m=>cols.map(c=>m[c]))));
      panel.hidden=true;
      button.setAttribute('aria-expanded','false');
      button.onclick=()=>{
        panel.hidden=!panel.hidden;
        button.setAttribute('aria-expanded',String(!panel.hidden));
        button.textContent=panel.hidden?'查看明细 · '+members.length:'收起明细';
      };
      grid.querySelector('tbody').rows[row].cells[0].append(button);
      detail.append(panel);
      return;
    }
    if(frame.kind!=='final')throw Error('INVALID_FRAME');
    closed=true;
    status.textContent=frame.fallback?'模型引用未通过校验，已使用核验摘要':'核验完成';
    if(frame.detailStatus==='unavailable')status.append('。未取得指定分组明细');
    summary.append(element('h3','核验摘要'),element('p',current.summary));
  };
}
