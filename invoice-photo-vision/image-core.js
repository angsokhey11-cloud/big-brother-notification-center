import {foldReference,foldRaster} from "./fold-page.js";
import {gridPage} from "./grid-page.js";

// Small, bounded thumbnail analysis. No invented document corners or text.
const lim=(v,a,b)=>Math.max(a,Math.min(b,v));
function thumbnail(src){
 const w=src.width,h=src.height,s=Math.min(1,320/Math.max(w,h)),tw=Math.round(w*s),th=Math.round(h*s),d=new Uint8Array(tw*th*3);
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
  const i=(Math.min(h-1,Math.floor((y+.5)*h/th))*w+Math.min(w-1,Math.floor((x+.5)*w/tw)))*4,j=(y*tw+x)*3;
  d[j]=src.data[i];d[j+1]=src.data[i+1];d[j+2]=src.data[i+2];
 }return {w:tw,h:th,d};
}
function paperEdges(t){
 const {w,h,d}=t,ext=new Uint8Array(w*h),light=new Uint8Array(w*h);
 for(let i=0;i<w*h;i++){const r=d[i*3],g=d[i*3+1],b=d[i*3+2];ext[i]=+(r>=247&&g>=247&&b>=247||r-g>14&&(r-b>15||b-g>8));light[i]=+(r>130&&g>145&&b>140&&Math.abs(r-g)<25&&Math.abs(g-b)<45&&!ext[i]);}
 const med=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
 function scan(side){
  const vert=side%2===0,n=vert?w:h,len=vert?h:w,pts=[];
  for(let i=Math.ceil(n*.12);i<n*.88;i+=2){
   const idx=j=>vert?(side===0?j:len-1-j)*w+i:i*w+(side===3?j:len-1-j);
   let outside=0;
   for(let j=1;j<Math.min(len*.25,len-11);j++){
    outside+=ext[idx(j-1)];if(j<2||outside/j<.72)continue;
    let prev=0,inside=0;for(let k=Math.max(0,j-5);k<j;k++)prev+=ext[idx(k)];for(let k=j;k<j+10;k++)inside+=light[idx(k)];
    if(prev/Math.min(5,j)>=.6&&inside>=5){pts.push([i,side===0||side===3?j:len-1-j]);break;}
   }
  }
  if(pts.length<Math.max(10,n*.19))return null;
  let best=[];
  for(let a=0;a<pts.length;a+=3)for(let b=a+4;b<pts.length;b+=3){
   if(pts[b][0]-pts[a][0]<n*.22)continue;const m=(pts[b][1]-pts[a][1])/(pts[b][0]-pts[a][0]);if(Math.abs(m)>.30)continue;const k=pts[a][1]-m*pts[a][0];
   const hit=pts.filter(p=>Math.abs(p[1]-m*p[0]-k)<=2.6);if(hit.length>best.length)best=hit;
  }
  if(best.length<pts.length*.65||best.length<n*.20||best.at(-1)[0]-best[0][0]<n*.48)return null;
  const slopes=[];for(let a=0;a<best.length;a+=2)for(let b=a+2;b<best.length;b+=3)if(best[b][0]-best[a][0]>n*.20)slopes.push((best[b][1]-best[a][1])/(best[b][0]-best[a][0]));
  if(!slopes.length)return null;const m=med(slopes),k=med(best.map(p=>p[1]-m*p[0]));return {m,k};
 }
 const a=scan(0),b=scan(1),c=scan(2),e=scan(3);if(!a||!b||!c||!e)return null;
 const meet=(h,v)=>{const x=(v.m*h.k+v.k)/(1-v.m*h.m);return {x,y:h.m*x+h.k};};
 const pts=[meet(a,e),meet(a,b),meet(c,b),meet(c,e)];if(pts.some(p=>p.x<0||p.x>w-1||p.y<0||p.y>h-1))return null;
 return pts.map(p=>({x:p.x/(w-1)*1000,y:p.y/(h-1)*1000}));
}
function lineAngle(t){
 const {w,h,d}=t,points=[];
 // Dark blue printed grid line pixels, not pale paper or red stamps.
 for(let y=Math.floor(h*.20);y<h*.82;y++)for(let x=Math.floor(w*.07);x<w*.93;x++){
  const i=(y*w+x)*3,r=d[i],g=d[i+1],b=d[i+2];
  if(b-r>13&&g-r>2&&r<145&&b<210)points.push([x-w/2,y-h/2]);
 }
 if(points.length<100)return 0;
 const bins=new Float32Array(Math.ceil(Math.hypot(w,h))+8),center=bins.length/2;
 const score=angle=>{
  bins.fill(0);const a=angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  for(const [x,y] of points){const k=Math.round(y*c-x*s+center);if(k>=0&&k<bins.length)bins[k]++;}
  let sum=0;for(let i=1;i<bins.length-1;i++){const v=bins[i]+.35*(bins[i-1]+bins[i+1]);sum+=v*v;}return sum;
 };
 const zero=score(0);let best=zero,angle=0;
 for(let a=-12;a<=12;a+=.5){const v=score(a);if(v>best){best=v;angle=a;}}
 return best>zero*1.12&&Math.abs(angle)>=1&&Math.abs(angle)<12?angle:0;
}
function validQuad(c){
 if(!Array.isArray(c)||c.length!==4||c.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>1000||p.y<0||p.y>1000))return false;
 const cross=(a,b,c)=>(b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);
 const area=c.reduce((s,p,i)=>s+p.x*c[(i+1)%4].y-p.y*c[(i+1)%4].x,0)/2;
 return area>=300000&&c.every((p,i)=>cross(p,c[(i+1)%4],c[(i+2)%4])>0);
}
function prepareGeometry(src,proposal){
 const t=thumbnail(src),local=paperEdges(t);
 // Prefer complete AI boundary; use local detector only with four verified edges.
 const ai=proposal.page_complete&&validQuad(proposal.corners)?proposal.corners:null;
 // Refine the model's boundary only when independent pixel edges closely agree.
 const localValid=validQuad(local);
 const agrees=ai&&localValid&&ai.every((p,i)=>Math.hypot(p.x-local[i].x,p.y-local[i].y)<=35);
 // Independently corroborated edges take priority. Conflicting detections are
 // not permission to trim away a different portion of an accounting document.
 const conflict=ai&&localValid&&!agrees;
 const c=conflict?null:agrees?local:ai||(localValid?local:null);
 return {corners:c,page_complete:!!c,rotation:proposal.rotation,angle:c?0:lineAngle(t),source:c?(c===local?"local_edges":"ai_edges"):"full_frame"};
}
function lightSharpen(out){
 const {width:w,height:h,data}=out,prev=new Uint8Array(data);
 // Low-amplitude unsharp mask; no thresholding or ink replacement.
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  const i=(y*w+x)*4;
  for(let c=0;c<3;c++){
   const v=prev[i+c],mean=(prev[i-4+c]+prev[i+4+c]+prev[i-w*4+c]+prev[i+w*4+c])/4;
   const detail=v-mean;
   data[i+c]=Math.round(lim(v+lim(detail*.22,-8,8),0,255));
  }
 }return out;
}

// Pixel-only document correction: no synthesis, handwriting or text rewriting.
function warpPixels(src,proposal,maxSide=1440){
 const w=src.width,h=src.height;
 if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<32||h<32||w*h>8_000_000||src.data.length!==w*h*4)throw Error("IMAGE_DIMENSIONS");
 let corners=proposal.corners;
 let crop=false;
 const full=[{x:0,y:0},{x:w-1,y:0},{x:w-1,y:h-1},{x:0,y:h-1}];
 let pts=full;
 if(corners&&proposal.page_complete){
  const p=corners.map(q=>({x:q.x*(w-1)/1000,y:q.y*(h-1)/1000}));
  const cx=p.reduce((s,q)=>s+q.x,0)/4,cy=p.reduce((s,q)=>s+q.y,0)/4;
  // Expand the proposed paper boundaries; avoid clipping ink at edges.
  // One uniform expansion preserves the quadrilateral, unlike per-corner clamping.
  let expand=proposal.grid_verified?1:1.025;
  if(!proposal.grid_verified)for(const q of p){const dx=q.x-cx,dy=q.y-cy;
   if(dx>0)expand=Math.min(expand,(w-1-cx)/dx);else if(dx<0)expand=Math.min(expand,-cx/dx);
   if(dy>0)expand=Math.min(expand,(h-1-cy)/dy);else if(dy<0)expand=Math.min(expand,-cy/dy);
  }
  const padded=p.map(q=>({x:cx+(q.x-cx)*expand,y:cy+(q.y-cy)*expand}));
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const pw=(dist(padded[0],padded[1])+dist(padded[3],padded[2]))/2,ph=(dist(padded[0],padded[3])+dist(padded[1],padded[2]))/2;
  if(pw>0.48*w&&ph>0.48*h&&pw/ph>0.45&&pw/ph<2.25){pts=padded;crop=true}
 }
 // Projective map from unit rectangle to original four corners.
 const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
 const pw=(dist(pts[0],pts[1])+dist(pts[3],pts[2]))/2+1,ph=(dist(pts[0],pts[3])+dist(pts[1],pts[2]))/2+1;
 const scale=Math.min(1,maxSide/Math.max(pw,ph));
 const ow=Math.max(1,Math.round(pw*scale)),oh=Math.max(1,Math.round(ph*scale));
 const [a,b,c,d]=pts;
 const dx1=b.x-c.x,dx2=d.x-c.x,dx3=a.x-b.x+c.x-d.x,dy1=b.y-c.y,dy2=d.y-c.y,dy3=a.y-b.y+c.y-d.y;
 const den=dx1*dy2-dx2*dy1;
 if(Math.abs(den)<1e-6)throw Error("IMAGE_GEOMETRY");
 const g=(dx3*dy2-dx2*dy3)/den,k=(dx1*dy3-dx3*dy1)/den;
 const ax=b.x-a.x+g*b.x,bx=d.x-a.x+k*d.x,ay=b.y-a.y+g*b.y,by=d.y-a.y+k*d.y;
 const rot=[0,90,180,270].includes(proposal.rotation)?proposal.rotation:0;
 const dw=rot===90||rot===270?oh:ow,dh=rot===90||rot===270?ow:oh;
 const data=new Uint8Array(dw*dh*4);let missing=0;
 const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
 // Local paper brightness estimates, using bright quantile in coarse tiles.
 const nx=10,ny=12,tiles=new Float32Array(nx*ny),paperR=[],paperG=[],paperB=[];
 for(let ty=0;ty<ny;ty++)for(let tx=0;tx<nx;tx++){
  const vals=[];
  for(let yy=0;yy<8;yy++)for(let xx=0;xx<8;xx++){
   const x=Math.min(w-1,Math.floor((tx+(xx+.5)/8)*w/nx)),y=Math.min(h-1,Math.floor((ty+(yy+.5)/8)*h/ny)),i=(y*w+x)*4;
   const r=src.data[i],g=src.data[i+1],b=src.data[i+2],l=.299*r+.587*g+.114*b;
   vals.push(l);
   if(l>145&&Math.max(r,g,b)-Math.min(r,g,b)<55&&Math.abs(r-g)<24){paperR.push(r);paperG.push(g);paperB.push(b);}
  }
  vals.sort((a,b)=>a-b);tiles[ty*nx+tx]=Math.max(100,vals[54]);
 }
 const med=a=>{a.sort((x,y)=>x-y);return a[Math.floor(a.length/2)]||200;};
 const pr=med(paperR),pg=med(paperG),pb=med(paperB),neutral=(pr+pg+pb)/3;
 const balance=paperR.length>100?[pr,pg,pb].map(v=>clamp(1+(neutral/Math.max(1,v)-1)*.55,.92,1.10)):[1,1,1];
 for(let y=0;y<oh;y++)for(let x=0;x<ow;x++){
  const u=x/Math.max(1,ow-1),v=y/Math.max(1,oh-1),z=1+g*u+k*v;
  const rawX=(ax*u+bx*v+a.x)/z,rawY=(ay*u+by*v+a.y)/z;
  const sx=clamp(rawX,0,w-1),sy=clamp(rawY,0,h-1);
  const ix=Math.floor(sx),iy=Math.floor(sy),fx=sx-ix,fy=sy-iy;
  const i00=(iy*w+ix)*4,i10=(iy*w+Math.min(w-1,ix+1))*4,i01=(Math.min(h-1,iy+1)*w+ix)*4,i11=(Math.min(h-1,iy+1)*w+Math.min(w-1,ix+1))*4;
  const tx=clamp(sx/w*nx-.5,0,nx-1),ty=clamp(sy/h*ny-.5,0,ny-1),tx0=Math.floor(tx),ty0=Math.floor(ty),tx1=Math.min(nx-1,tx0+1),ty1=Math.min(ny-1,ty0+1),px=tx-tx0,py=ty-ty0;
  const bg=(tiles[ty0*nx+tx0]*(1-px)+tiles[ty0*nx+tx1]*px)*(1-py)+(tiles[ty1*nx+tx0]*(1-px)+tiles[ty1*nx+tx1]*px)*py;
  const gain=clamp(231/bg,.96,1.70);
  const ox=rot===90?oh-1-y:rot===180?ow-1-x:rot===270?y:x,oy=rot===90?x:rot===180?oh-1-y:rot===270?ow-1-x:y,oi=(oy*dw+ox)*4;
  if(proposal.grid_verified&&(rawX<0||rawX>w-1||rawY<0||rawY>h-1)){data.fill(255,oi,oi+4);missing++;continue;}
  for(let ch=0;ch<3;ch++){
   const value=((src.data[i00+ch]*(1-fx)+src.data[i10+ch]*fx)*(1-fy)+(src.data[i01+ch]*(1-fx)+src.data[i11+ch]*fx)*fy);
   // Shared local luminance gain and modest channel correction preserve ink colors.
   const bright=value*gain*balance[ch];
   data[oi+ch]=Math.round(clamp(bright<200?bright+(bright-180)*.035:bright,0,255));
  }
  data[oi+3]=255;
 }
 return {width:dw,height:dh,data,cropped:crop,missing_fraction:missing/(dw*dh)};
}

export function correctPixels(src,proposal,maxSide=1440){
 if(!Number.isSafeInteger(src.width)||!Number.isSafeInteger(src.height)||src.width<32||src.height<32||src.width*src.height>8_000_000||src.data.length!==src.width*src.height*4)throw Error("IMAGE_DIMENSIONS");
 // Use multiple printed grid lines for projective axes; four separately observed
 // outer paper transitions determine the actual page extent. Never crop to table.
 if(proposal.rotation===0||proposal.rotation==null){
  const scan=gridPage(src);
  if(scan&&validQuad(scan.corners.map(p=>({x:(p.x+35)/1.07,y:(p.y+35)/1.07})))&&
   (!proposal.page_complete||!validQuad(proposal.corners)||scan.corners.every((p,i)=>Math.hypot(p.x-proposal.corners[i].x,p.y-proposal.corners[i].y)<=200))){
   const candidate=warpPixels(src,{corners:scan.corners,page_complete:true,rotation:0,grid_verified:true},maxSide);
   if(candidate.cropped&&candidate.missing_fraction<=.018){
    const residual=lineAngle(thumbnail(candidate));
    if(Math.abs(residual)<2)return {...lightSharpen(candidate),geometry_source:"grid_paper_edges",quality:"cropped",residual_degrees:residual,deskew_degrees:0,grid_lines:[scan.horizontal,scan.vertical]};
   }
  }
 }
 // Grid failed: never allow unverified AI corner proposals to crop a page.
 // Enhance the complete source, then optionally correct width variation by
 // matching printed grid bands. This is a partial dewarp, not a full scan.
 const upright=proposal.rotation===0||proposal.rotation==null;
 const bands=upright?foldReference(src):null;
 let out=warpPixels(src,{corners:null,page_complete:false,rotation:proposal.rotation},maxSide);
 if(bands){const fixed=foldRaster(out,bands,maxSide);if(fixed)return {...lightSharpen(fixed),residual_degrees:lineAngle(thumbnail(fixed))};}
 const residual=lineAngle(thumbnail(out));
 return {...lightSharpen(out),geometry_source:"full_frame",quality:"boundary_uncertain",residual_degrees:residual,deskew_degrees:0};
}
