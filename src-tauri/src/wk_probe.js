(() => {
 const step='__STEP__', exact=s=>[...document.querySelectorAll('body *')].reverse().find(n=>n.textContent.trim()===s && n.getClientRects().length);
 const frame=[...document.querySelectorAll('iframe')].find(n=>n.srcdoc)||document.querySelector('iframe');
 const click=n=>{if(!n)return false;n.click();return true}
 let acted=false;
 if(step==='tick'){sessionStorage.setItem('wkTick','1');setTimeout(()=>location.reload(),100);}
 if(step==='ready')requestAnimationFrame(()=>window.__probeFrame=true);
 if(step==='ready')window.__TAURI_INTERNALS__.invoke('get_app_version').then(v=>window.__neoProbeVersion=v);
 if(step==='reload')setTimeout(()=>location.reload(),120);
 if(step==='chat')acted=click(exact('R2 WEB-02'));
 if(step==='file')acted=click(exact('signup.html'));
 if((step==='anchor'||step==='ticket')&&frame){
   frame.contentWindow.postMessage('neo-fixture-'+step,'*'); acted=true;
 }
 if(step==='escape')document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 if(step==='search')document.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true}));
 if(step==='deck')acted=click(exact('R2 PPT-03'));
 if(step==='ppt')acted=click(exact('venue.pptx'));
 if(step==='bottom'){
   for(const el of document.querySelectorAll('*'))if(el.scrollHeight>el.clientHeight+500 && el.querySelector('img') && el.getBoundingClientRect().x>150 && ['auto','scroll'].includes(getComputedStyle(el).overflowY)){el.scrollTop=el.scrollHeight;acted=true}
 }
 return {step,raf:!!window.__probeFrame,tick:!!window.__tick,sample:document.body.innerText.includes("本地验收样本"),animations:document.getAnimations().length,acted,version:window.__neoProbeVersion||null,visibility:document.visibilityState,focus:document.hasFocus(),composer:!!document.querySelector('[data-testid=chat-composer-textarea]'),width:innerWidth,height:innerHeight,images:[...document.images].filter(n=>n.naturalWidth>900).map(n=>n.naturalWidth),frames:document.querySelectorAll('iframe').length,hasWeb:!!exact('R2 WEB-02'),hasFile:!!exact('signup.html'),hasDeck:!!exact('venue.pptx'),search:!!document.querySelector('input[placeholder*=当前会话]')};
})()
