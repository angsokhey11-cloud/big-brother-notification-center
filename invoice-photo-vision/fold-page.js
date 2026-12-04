export function foldReference(src){
 const w=src.width,h=src.height,scale=Math.min(1,360/Math.max(w,h)),tw=Math.round(w*scale),th=Math.round(h*scale),gray=new Float32Array(tw*th),blue=new Uint8Array(tw*th);
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
  const i=(Math.min(h-1,Math.floor((y+.5)*h/th))*w+Math.min(w-1,Math.floor((x+.5)*w/tw)))*4,j=y*tw+x,r=src.data[i],g=src.data[i+1],b=src.data[i+2];
  gray[j]=.299*r+.587*g+.114*b;blue[j]=+(b-r>5&&g-r>0&&r<210);
 }
 function band(center){
  const cy=center*th,half=Math.round(th*.082),y0=Math.round(cy)-half,y1=Math.round(cy)+half,points=[];
  for(let y=y0;y<=y1;y++)for(let x=4;x<tw-4;x++){
   const j=y*tw+x,v=gray[j],a=Math.max(gray[j-3],gray[j-4]),b=Math.max(gray[j+3],gray[j+4]);
   if((blue[j]||v<150)&&Math.min(a,b)-v>=12)points.push([x,y]);
  }
  const bins=new Uint16Array(tw+2*half+8),offset=half+4,peaks=[];
  for(let n=-35;n<=35;n++){
   const m=n*.01;bins.fill(0);
   for(const [x,y] of points)bins[Math.round(x-m*(y-cy))+offset]++;
   for(let x=4;x<tw-4;x++){const k=x+offset,s=bins[k]+bins[k-1]+bins[k+1];if(s>=(y1-y0)*.50&&bins[k]>=bins[k-1]&&bins[k]>=bins[k+1])peaks.push({x,m,s});}
  }
  peaks.sort((a,b)=>b.s-a.s);const lines=[];
  for(const p of peaks.slice(0,250)){
   if(lines.some(q=>Math.abs(p.x-q.x)<tw*.023))continue;
   const hits=new Uint8Array(y1-y0+1);
   for(const [x,y] of points)if(Math.abs(x-p.x-p.m*(y-cy))<=1.35)hits[y-y0]=1;
   const support=hits.reduce((a,b)=>a+b,0)/hits.length;
   if(support>=.60)lines.push({...p,support});
   if(lines.length>=10)break;
  }
  const m=lines.map(x=>x.m).sort((a,b)=>a-b)[Math.floor(lines.length/2)];
  const fit=lines.filter(x=>Math.abs(x.m-m)<.15).sort((a,b)=>a.x-b.x);
  // Seven grid boundaries: six columns, including wide description.
  let best=null;
  for(let i=0;i+6<fit.length;i++){
   const a=fit.slice(i,i+7),span=a[6].x-a[0].x;if(span<tw*.55)continue;
   const gaps=a.slice(1).map((p,k)=>(p.x-a[k].x)/span);
   if(gaps[0]<.035||gaps[0]>.12||gaps[1]<.27||gaps[1]>.45||gaps.slice(2).some(g=>g<.065||g>.27))continue;
   const score=a.reduce((s,p)=>s+p.support,0);if(!best||score>best.score)best={score,cy:cy/(th-1),left:a[0].x/(tw-1),right:a[6].x/(tw-1),lm:a[0].m,rm:a[6].m,lines:a};
  }
  return {best,fit,cy:cy/(th-1)};
 }
 const raw=[.32,.43,.56,.63].map(band),anchor=raw.find(b=>b.best)?.best;
 if(!anchor)return null;
 const template=anchor.lines.map(p=>p.x/(tw-1));
 const bands=[];
 for(const b of raw){
  let best=null;
  const f=b.fit.map(p=>p.x/(tw-1));
  for(let i=0;i<template.length-2;i++)for(let j=i+2;j<template.length;j++)for(let a=0;a<f.length-2;a++)for(let z=a+2;z<f.length;z++){
   const scale=(f[z]-f[a])/(template[j]-template[i]),shift=f[a]-scale*template[i];if(scale<.75||scale>1.3||Math.abs(shift)>.16)continue;
   const pairs=[];for(const t of template){const pred=shift+scale*t;let near=null;for(const x of f)if(Math.abs(x-pred)<.012&&(!near||Math.abs(x-pred)<Math.abs(near.x-pred)))near={x,t};if(near)pairs.push(near);}
   if(pairs.length<5||pairs.at(-1).t-pairs[0].t<.48)continue;
   const err=pairs.reduce((sum,p)=>sum+Math.abs(p.x-shift-scale*p.t),0),score=pairs.length-err*5-Math.abs(shift)*.1;
   if(!best||score>best.score)best={scale,shift,score,cy:b.cy};
  }
  if(best)bands.push(best);
 }
 if(bands.length<3||bands.at(-1).cy-bands[0].cy<.20)return null;
 return bands;
}
// Rectify width/offset across horizontal fold. Enclose entire source rectangle.
export function foldRaster(page,bands,maxSide=1100){
 if(!bands||bands.length<3)return null;
 const w=page.width,h=page.height;
 const first=bands[0],last=bands.at(-1),change=Math.max(...bands.map(b=>b.scale))-Math.min(...bands.map(b=>b.scale));
 if(change<.035)return null;
 const at=y=>{if(y<=first.cy)return first;if(y>=last.cy)return last;let i=1;while(bands[i].cy<y)i++;const a=bands[i-1],b=bands[i],t=(y-a.cy)/(b.cy-a.cy);return {scale:a.scale+(b.scale-a.scale)*t,shift:a.shift+(b.shift-a.shift)*t};};
 const rows=Array.from({length:h},(_,y)=>at(y/(h-1)));
 const lo=Math.min(...rows.map(p=>-p.shift/p.scale)),hi=Math.max(...rows.map(p=>(1-p.shift)/p.scale));
 if(hi-lo>1.25||hi-lo<.9)return null;
 const width=Math.round((w-1)*(hi-lo))+1,s=Math.min(1,maxSide/Math.max(width,h)),ow=Math.max(1,Math.round(width*s)),oh=Math.max(1,Math.round(h*s)),data=new Uint8Array(ow*oh*4);
 for(let y=0;y<oh;y++){
  const sy=y*(h-1)/Math.max(1,oh-1),iy=Math.floor(sy),jy=Math.min(h-1,iy+1),fy=sy-iy,p=at(sy/(h-1));
  for(let x=0;x<ow;x++){
   const sx=(lo+(hi-lo)*x/Math.max(1,ow-1))*p.scale*(w-1)+p.shift*(w-1),i=(y*ow+x)*4;
   if(sx<0||sx>w-1){data.fill(255,i,i+4);continue;}
   const ix=Math.floor(sx),jx=Math.min(w-1,ix+1),fx=sx-ix;
   for(let c=0;c<3;c++)data[i+c]=Math.round((page.data[(iy*w+ix)*4+c]*(1-fx)+page.data[(iy*w+jx)*4+c]*fx)*(1-fy)+(page.data[(jy*w+ix)*4+c]*(1-fx)+page.data[(jy*w+jx)*4+c]*fx)*fy);
   data[i+3]=255;
  }
 }
 return {...page,width:ow,height:oh,data,cropped:false,geometry_source:"fold_mesh_full_frame",quality:"boundary_uncertain",fold_bands:bands.length,deskew_degrees:0};
}
