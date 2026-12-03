export function gridReference(src){
 const w=src.width,h=src.height,scale=Math.min(1,360/Math.max(w,h)),tw=Math.round(w*scale),th=Math.round(h*scale),points=[];
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
  const i=(Math.min(h-1,Math.floor((y+.5)*h/th))*w+Math.min(w-1,Math.floor((x+.5)*w/tw)))*4;
  const r=src.data[i],g=src.data[i+1],b=src.data[i+2];
  if(b-r>10&&g-r>2&&r<205&&b<245&&x>tw*.025&&x<tw*.975&&y>th*.10&&y<th*.85)points.push([x,y]);
 }
 if(points.length<150||points.length>36000)return null;
 function family(vertical){
  const along=vertical?th:tw,across=vertical?tw:th,center=along/2,offset=along,nb=across+2*along+4,peaks=[];
  const bins=new Uint16Array(nb);
  for(let j=-35;j<=35;j++){
   const m=j*.01;bins.fill(0);
   for(const p of points){const a=p[vertical?1:0],b=p[vertical?0:1];bins[Math.round(b-m*(a-center))+offset]++;}
   for(let k=offset;k<offset+across;k++)if(bins[k]+bins[k-1]+bins[k+1]>=along*(vertical?.20:.30)&&bins[k]>=bins[k-1]&&bins[k]>=bins[k+1])peaks.push({m,b:k-offset,n:bins[k]+bins[k-1]+bins[k+1]});
  }
  peaks.sort((a,b)=>b.n-a.n);const out=[];
  for(const p of peaks.slice(0,250)){
   if(out.some(q=>Math.abs(p.b-q.b)<along*.025))continue;
   const hit=new Uint8Array(along);let lo=along,hi=0;
   for(const point of points){const a=point[vertical?1:0],b=point[vertical?0:1];if(Math.abs(b-p.m*(a-center)-p.b)<=1.2){hit[a]=1;lo=Math.min(lo,a);hi=Math.max(hi,a);}}
   const count=hit.reduce((s,v)=>s+v,0),span=hi-lo+1;
   if(span<along*(vertical?.23:.33)||count<along*(vertical?.17:.24)||count/span<.54)continue;
   out.push({...p,k:p.b-p.m*center,lo,hi,count});if(out.length>=16)break;
  }
  const med=out.map(p=>p.m).sort((a,b)=>a-b)[Math.floor(out.length/2)];
  return out.filter(p=>Math.abs(p.m-med)<=.10).sort((a,b)=>a.b-b.b);
 }
 const hs=family(false),vs=family(true);
 if(hs.length<5||vs.length<3)return null;
 function fit(lines,dim){
  let best=[];
  for(const a of lines)for(const b of lines){if(b.b-a.b<dim*.22)continue;const m=(b.m-a.m)/(b.b-a.b),k=a.m-m*a.b;if(Math.abs(m)>.003)continue;
   const hit=lines.filter(p=>Math.abs(p.m-m*p.b-k)<=.018);if(hit.length>best.length)best=hit;
  }
  if(best.length<Math.ceil(lines.length*.65)||best.length<3)return null;
  const xb=best.reduce((s,p)=>s+p.b,0)/best.length,yb=best.reduce((s,p)=>s+p.m,0)/best.length;
  const m=best.reduce((s,p)=>s+(p.b-xb)*(p.m-yb),0)/best.reduce((s,p)=>s+(p.b-xb)**2,0),k=yb-m*xb;
  return {at:b=>({m:m*b+k,k:b-(m*b+k)*dim/2}),lo:best[0].b,hi:best.at(-1).b,count:best.length};
 }
 const H=fit(hs,tw),V=fit(vs,th);if(!H||!V||H.hi-H.lo<th*.22||V.hi-V.lo<tw*.35)return null;
 const a=H.at(H.lo),b=H.at(H.hi),l=V.at(V.lo),r=V.at(V.hi);
 const meet=(h,v)=>{const x=(v.m*h.k+v.k)/(1-v.m*h.m);return {x:x/(tw-1)*1000,y:(h.m*x+h.k)/(th-1)*1000};};
 return {corners:[meet(a,l),meet(a,r),meet(b,r),meet(b,l)],horizontal:H.count,vertical:V.count};
}
export function gridPage(src){
 const ref=gridReference(src);if(!ref)return null;
 const [a,b,c,d]=ref.corners,dx1=b.x-c.x,dx2=d.x-c.x,dx3=a.x-b.x+c.x-d.x,dy1=b.y-c.y,dy2=d.y-c.y,dy3=a.y-b.y+c.y-d.y,den=dx1*dy2-dx2*dy1;
 if(Math.abs(den)<1)return null;
 const g=(dx3*dy2-dx2*dy3)/den,k=(dx1*dy3-dx3*dy1)/den;
 const map=(u,v)=>{const z=1+g*u+k*v;if(z<.3||z>3)return {x:NaN,y:NaN};return {x:((b.x-a.x+g*b.x)*u+(d.x-a.x+k*d.x)*v+a.x)/z,y:((b.y-a.y+g*b.y)*u+(d.y-a.y+k*d.y)*v+a.y)/z};};
 const pale=(u,v)=>{const p=map(u,v);if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>1000||p.y<0||p.y>1000)return -1;
  const i=(Math.round(p.y*(src.height-1)/1000)*src.width+Math.round(p.x*(src.width-1)/1000))*4,r=src.data[i],g=src.data[i+1],b=src.data[i+2];return +(r>135&&g>140&&b>125&&Math.abs(r-g)<26&&Math.max(r,g,b)-Math.min(r,g,b)<65);};
 function edge(side){
  const horizontal=side%2===0,dir=side===0||side===3?-1:1,values=[];
  for(let n=0;n<35;n++){
   const t=.16+n*.68/34;let good=0,bad=0,last=.5;
   for(let i=0;i<200;i++){
    const z=.5+dir*i*.01,p=horizontal?pale(t,z):pale(z,t);
    if(p===1){good++;bad=0;last=z;}else bad++;
    if(bad>=7){if(good>=28)values.push(last);break;}
   }
  }
  if(values.length<14)return null;
  values.sort((a,b)=>a-b);const median=values[Math.floor(values.length/2)],agree=values.filter(v=>Math.abs(v-median)<.055);
  if(agree.length<values.length*.65||agree.length<14)return null;
  // Use the measured page extent rather than adding a fixed overscan.
  // Only tighten exceptionally coherent edges; retain the former safety
  // margin where the paper is curved, shadowed, or poorly observed.
  const q1=agree[Math.floor((agree.length-1)*.25)],q3=agree[Math.floor((agree.length-1)*.75)];
  const strong=agree.length>=22&&q3-q1<=.025;
  const padding=strong?.004:.015;
  return {v:median+dir*padding,n:agree.length};
 }
 const top=edge(0),right=edge(1),bottom=edge(2),left=edge(3);
 if(!top||!right||!bottom||!left)return null;
 const corners=[map(left.v,top.v),map(right.v,top.v),map(right.v,bottom.v),map(left.v,bottom.v)];
 if(corners.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<-35||p.x>1035||p.y<-35||p.y>1035))return null;
 return {...ref,corners};
}
