// Solo lectura. La última lista anterior incluye también las altas de ese día.
function progressStreak(data,today){
  const days=new Map(), removed=new Map();
  const key=h=>typeof h.id+":"+h.id;
  const valid=d=>/^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0,10)===d;
  for(const entry of data.deletedHistoryEntries||[]){
    const day=entry.slice(0,10);
    if(!removed.has(day))removed.set(day,new Set());
    removed.get(day).add(entry.slice(11));
  }
  let previous, lastWin, current=0, best=0;
  for(const day of Object.keys(data.history).filter(d=>valid(d)&&d<=today).sort()){
    const list=data.history[day]?.habits;
    const items=new Map((Array.isArray(list)?list:[]).map(h=>[key(h),h]));
    if(!Array.isArray(list)||items.size!==list.length||list.some(h=>typeof h.done!=="boolean")){
      previous=undefined;
      continue;
    }
    const plan=new Set(previous);
    for(const id of removed.get(day)||[])plan.add(id);
    let known=!!previous || ![...plan].some(id=>!id.startsWith("string:pm:"));
    for(const [id,h] of items){
      if(plan.has(id))continue;
      const created=typeof h.id==="string" && /^pm:(\d{4}-\d\d-\d\d):/.exec(h.id)?.[1];
      if(created===day){plan.delete(id);continue;}
      // Los identificadores antiguos no garantizan la fecha de alta.
      if(!previous || created>day)known=false;
      else if(created && created<day)plan.add(id);
    }
    for(const id of removed.get(day)||[])if(id.startsWith("string:pm:"+day+":"))plan.delete(id);
    previous=new Set(items.keys());
    if(!known)continue;
    const total=plan.size, done=[...plan].filter(id=>items.get(id)?.done).length;
    const minimum=Math.ceil(4*total/5);
    const win=total>0 && done>=minimum;
    days.set(day,{total,done,minimum,win,perfect:win&&done===total});
    if(win){
      current=Date.parse(day)-Date.parse(lastWin)===86400000?current+1:1;
      lastWin=day;
      best=Math.max(best,current);
    }
  }
  if(Date.parse(today)-Date.parse(lastWin)>86400000)current=0;
  return {days,current,best};
}
if(typeof module!=="undefined")module.exports=progressStreak;
