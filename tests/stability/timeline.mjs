// Executed in the browser. Store only relative times and a count of approvals.
// Use the same DOM checks and trusted Playwright clicks in both modes.
export function watchTurn(previous){
  window.stopTiming?.();
  const marks={};
  window.deliveryMarks=marks;
  let start,button;
  const ms=()=>Math.round((performance.now()-start)*100)/100;
  function key(e){
    if(start===undefined&&e.key==='Enter'&&e.isTrusted)start=performance.now();
  }
  function click(e){
    if(!e.isTrusted||start===undefined)return;
    const path=e.composedPath();
    if(path.some(n=>n.textContent?.trim()==='允许一次')){
      const name=marks.click===undefined?'click':'detailClick';
      marks[name]=ms();
      marks.approvals=(marks.approvals??0)+1;
    }
  }
  const observer=new MutationObserver(records=>{
    if(start===undefined)return;
    if(!button?.isConnected)button=undefined;
    for(const record of records){
      for(const node of [...record.addedNodes,record.target]){
        if(!node.isConnected||!node.textContent?.includes('允许一次'))continue;
        const root=node.nodeType===Node.TEXT_NODE?node.parentElement:node;
        if(!root)continue;
        const match=[root,...root.querySelectorAll('button,[role=button],span')].find(n=>n.textContent.trim()==='允许一次'&&n.getClientRects().length);
        if(match&&match!==button&&(!button||!button.contains(match)&&!match.contains(button))){
          button=match;
          if(marks.click===undefined)marks.approvalDom??=ms();
          else marks.detailDom??=ms();
        }
      }
    }
    if(marks.tableDom===undefined){
      const card=[...document.querySelectorAll('[data-dari-delivery]')].at(-1);
      if(card&&card.dataset.dariDelivery!==previous&&card.querySelector('tbody tr')){
        marks.tableDom=ms();
        requestAnimationFrame(()=>requestAnimationFrame(()=>{marks.tableFrame=ms()}));
      }
    }
  });
  document.addEventListener('keydown',key,true);
  document.addEventListener('click',click,true);
  observer.observe(document.body,{subtree:true,childList:true,characterData:true});
  window.stopTiming=()=>{
    observer.disconnect();
    document.removeEventListener('keydown',key,true);
    document.removeEventListener('click',click,true);
  };
}
