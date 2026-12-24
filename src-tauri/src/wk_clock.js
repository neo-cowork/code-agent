;(() => {
 if (window !== top || location.hostname !== 'localhost' || window.__tick || !sessionStorage.getItem('wkTick')) return;
 window.__tick=true;
 window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);
 window.cancelAnimationFrame=id=>clearTimeout(id);
 setInterval(()=>{
   for (const a of document.getAnimations()) {
     if(a.playState==='running' && Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
   }
 },300);
})();
