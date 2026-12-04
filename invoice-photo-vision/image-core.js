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
   const bright=proposal.raw_pixels?value:value*gain*balance[ch];
   data[oi+ch]=Math.round(clamp(proposal.raw_pixels?bright:bright<200?bright+(bright-180)*.035:bright,0,255));
  }
  data[oi+3]=255;
 }
 return {width:dw,height:dh,data,cropped:crop,missing_fraction:missing/(dw*dh),source_boundary:pts.map(p=>[p.x/(w-1),p.y/(h-1)])};
}

function curvedPaper(src,maxSide=1100){
 const {width:w,height:h,data}=src,s=Math.min(1,420/Math.max(w,h)),tw=Math.round(w*s),th=Math.round(h*s),n=tw*th;
 if(tw<40||th<40)return null;
 const chroma=new Float32Array(n),median=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const i=(Math.round(y*(h-1)/(th-1))*w+Math.round(x*(w-1)/(tw-1)))*4;chroma[y*tw+x]=(data[i]-data[i+1])/Math.max(40,data[i]+data[i+1]);}
 // Only activate on independently observed warm floor/background. Never use this heuristic on unknown backgrounds.
 const corners=[[0,0],[tw-5,0],[tw-5,th-5],[0,th-5]].map(([x,y])=>{const a=[];for(let j=y;j<y+5;j++)for(let i=x;i<x+5;i++)a.push(chroma[j*tw+i]);return median(a);});
 const bg=Math.min(...corners),inside=[];
 for(let y=Math.floor(th*.24);y<th*.76;y+=3)for(let x=Math.floor(tw*.24);x<tw*.76;x+=3)inside.push(chroma[y*tw+x]);
 const paper=median(inside);if(bg<.065||bg-paper<.035)return null;
 const cut=paper+(bg-paper)*.58,ext=new Uint8Array(n),q=new Int32Array(n);let tail=0,head=0;
 const push=i=>{if(!ext[i]&&chroma[i]>=cut){ext[i]=1;q[tail++]=i;}};
 for(let x=0;x<tw;x++){push(x);push((th-1)*tw+x);}for(let y=0;y<th;y++){push(y*tw);push(y*tw+tw-1);}
 while(head<tail){const i=q[head++],x=i%tw,y=Math.floor(i/tw);if(x>0)push(i-1);if(x<tw-1)push(i+1);if(y>0)push(i-tw);if(y<th-1)push(i+tw);}
 // The exterior is border-connected; dark ink or red stamps inside the page are not removed.
 const left=new Int32Array(th).fill(tw),right=new Int32Array(th).fill(-1),top=new Int32Array(tw).fill(th),bottom=new Int32Array(tw).fill(-1);
 let xmin=tw,xmax=-1,ymin=th,ymax=-1,area=0;
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++)if(!ext[y*tw+x]){
  left[y]=Math.min(left[y],x);right[y]=Math.max(right[y],x);top[x]=Math.min(top[x],y);bottom[x]=Math.max(bottom[x],y);
  xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);ymin=Math.min(ymin,y);ymax=Math.max(ymax,y);area++;
 }
 const bw=xmax-xmin+1,bh=ymax-ymin+1;
 if(xmin<2||ymin<2||xmax>tw-3||ymax>th-3||bw<tw*.48||bh<th*.48||area<.36*n||area/(bw*bh)<.82)return null;
 // Detect four real silhouette corners in normalized coordinates, not printed table corners.
 const pts=[];for(let y=ymin;y<=ymax;y++){if(right[y]<left[y])return null;pts.push([left[y],y],[right[y],y]);}
 const score=(p,k)=> (k===0||k===3?1:-1)*p[0]/bw+(k===0||k===1?1:-1)*p[1]/bh;
 const c=[0,1,2,3].map(k=>pts.reduce((a,b)=>score(b,k)<score(a,k)?b:a));
 const [a,b,d,e]=c; // clockwise TL TR BR BL
 if(b[0]-a[0]<bw*.65||d[0]-e[0]<bw*.65||e[1]-a[1]<bh*.65||d[1]-b[1]<bh*.65)return null;
 // All four edges are sampled from the observed silhouette. A small outward guard
 // preserves faint edge ink; irregular or interrupted contours fail closed.
 const N=32,pad=2;
 const side=(p,r,axis,arr,sign)=>{
  const out=[];for(let i=0;i<=N;i++){
   const t=i/N,k=Math.round(p[axis]+(r[axis]-p[axis])*t),linear=p[1-axis]+(r[1-axis]-p[1-axis])*t,raw=arr[k];
   if(!Number.isFinite(raw)||Math.abs(raw-linear)>(axis===0?bh:bw)*.16)return null;
   const xy=axis===0?[k,raw+sign*pad]:[raw+sign*pad,k];out.push(xy);
  }
  for(let i=1;i<out.length;i++)if(Math.hypot(out[i][0]-out[i-1][0],out[i][1]-out[i-1][1])>Math.max(bw,bh)*.10)return null;
  return out;
 };
 const T=side(a,b,0,top,-1),B=side(e,d,0,bottom,1),L=side(a,e,1,left,-1),R=side(b,d,1,right,1);
 if(!T||!B||!L||!R)return null;
 // Agreeing corner endpoints with outward guard in both axes.
 const A=[a[0]-pad,a[1]-pad],C=[b[0]+pad,b[1]-pad],D=[d[0]+pad,d[1]+pad],E=[e[0]-pad,e[1]+pad];
 function join(arr,p,r){const first=arr[0],last=arr[N];return arr.map((v,i)=>v.map((z,j)=>z+(1-i/N)*(p[j]-first[j])+i/N*(r[j]-last[j])));}
 const t=join(T,A,C),bb=join(B,E,D),l=join(L,A,E),r=join(R,C,D);
 const at=(arr,u)=>{const k=Math.min(N-1,Math.floor(u*N)),f=u*N-k;return arr[k].map((z,j)=>z*(1-f)+arr[k+1][j]*f);};
 const map=(u,v)=>{const p=at(t,u),q=at(bb,u),m=at(l,v),n=at(r,v);return p.map((z,j)=>z*(1-v)+q[j]*v+m[j]*(1-u)+n[j]*u-(A[j]*(1-u)*(1-v)+C[j]*u*(1-v)+D[j]*u*v+E[j]*(1-u)*v));};
 // Validate mesh orientation and bounds before rendering any output.
 const mesh=Array.from({length:N+1},(_,y)=>Array.from({length:N+1},(_,x)=>map(x/N,y/N)));
 for(let y=0;y<=N;y++)for(let x=0;x<=N;x++){const p=mesh[y][x];if(p[0]<0||p[0]>tw-1||p[1]<0||p[1]>th-1)return null;if(x<N&&y<N){const q=mesh[y][x+1],r=mesh[y+1][x];if((q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0])<bw*bh/(N*N)*.18)return null;}}
 // Audit every silhouette pixel against the mesh perimeter, not just sampled knots.
 const perimeter=[...t,...r.slice(1),...bb.slice(0,-1).reverse(),...l.slice(1,-1).reverse()];
 function enclosed(x,y){let hit=false;for(let i=0,j=perimeter.length-1;i<perimeter.length;j=i++){const a=perimeter[i],b=perimeter[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])hit=!hit;}return hit;}
 for(let y=ymin;y<=ymax;y++)if(!enclosed(left[y],y)||!enclosed(right[y],y))return null;
 for(let x=xmin;x<=xmax;x++)if(bottom[x]>=top[x]&&(!enclosed(x,top[x])||!enclosed(x,bottom[x])))return null;
 const pw=bw*(w-1)/(tw-1),ph=bh*(h-1)/(th-1),scale=Math.min(1,maxSide/Math.max(pw,ph)),width=Math.round(pw*scale),height=Math.round(ph*scale),out=new Uint8Array(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const u=x/(width-1)*N,v=y/(height-1)*N,ix=Math.min(N-1,Math.floor(u)),iy=Math.min(N-1,Math.floor(v)),fx=u-ix,fy=v-iy;
  const p=mesh[iy][ix],q=mesh[iy][ix+1],r=mesh[iy+1][ix],s=mesh[iy+1][ix+1];
  const coord=j=>(p[j]*(1-fx)+q[j]*fx)*(1-fy)+(r[j]*(1-fx)+s[j]*fx)*fy;
  const sx=coord(0)*(w-1)/(tw-1),sy=coord(1)*(h-1)/(th-1),a=Math.floor(sx),b=Math.floor(sy),c=Math.min(w-1,a+1),d=Math.min(h-1,b+1),dx=sx-a,dy=sy-b,i=(y*width+x)*4;
  for(let k=0;k<3;k++)out[i+k]=Math.round((data[(b*w+a)*4+k]*(1-dx)+data[(b*w+c)*4+k]*dx)*(1-dy)+(data[(d*w+a)*4+k]*(1-dx)+data[(d*w+c)*4+k]*dx)*dy);
  out[i+3]=255;
 }
 return {width,height,data:out,cropped:true,source_boundary:perimeter.map(p=>[p[0]/(tw-1),p[1]/(th-1)]),geometry_source:"curved_paper_mesh",quality:"cropped",missing_fraction:0,deskew_degrees:0,paper_extent:true};
}

function clippedPaper(src,maxSide=1100){
 const {width:w,height:h,data}=src,s=Math.min(1,420/Math.max(w,h)),tw=Math.round(w*s),th=Math.round(h*s);
 const c=new Float32Array(tw*th),med=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const i=(Math.round(y*(h-1)/(th-1))*w+Math.round(x*(w-1)/(tw-1)))*4;c[y*tw+x]=(data[i]-data[i+1])/Math.max(40,data[i]+data[i+1]);}
 const inside=[];for(let y=Math.floor(th*.24);y<th*.72;y+=3)for(let x=Math.floor(tw*.24);x<tw*.76;x+=3)inside.push(c[y*tw+x]);
 const paper=med(inside),cut=Math.max(.055,paper+.045);if(paper>.035)return null;
 // Find sustained warm background followed by sustained non-warm paper, only from the image edge.
 // Uncertain scanlines keep every pixel. No estimated missing corner is filled in.
 function edge(side){const horizontal=side%2===0,n=horizontal?tw:th,len=horizontal?th:tw,raw=new Int32Array(n).fill(-1),out=new Int32Array(n);
  const get=(i,j)=>c[horizontal?((side===0?j:len-1-j)*tw+i):(i*tw+(side===3?j:len-1-j))];
  for(let i=0;i<n;i++){
   let warm=0;for(let j=0;j<5;j++)warm+=get(i,j)>=cut;if(warm<4)continue;
   let hits=0;for(let j=0;j<Math.floor(len*.23);j++){
    hits+=get(i,j)>=cut;if(j<4)continue;
    let after=0,before=0;for(let k=0;k<6;k++){after+=get(i,j+k)<cut;before+=get(i,j-k>=0?j-k:0)>=cut;}
    if(hits/(j+1)<.76)break;
    if(after>=5&&before>=3){raw[i]=j;break;}
   }
  }
  // Require neighbouring evidence on both sides; pad outwards to retain the actual paper edge.
  for(let i=3;i<n-3;i++){if(raw[i]<0)continue;const nearby=Array.from(raw.slice(i-3,i+4)).filter(v=>v>=0&&Math.abs(v-raw[i])<=5);if(nearby.length>=5)out[i]=Math.max(0,Math.min(...nearby)-3);}
  // Bridge short gaps only when flanked by matching observed edge positions.
  for(let i=0;i<n;){if(out[i]){i++;continue;}const a=i;while(i<n&&!out[i])i++;if(a>0&&i<n&&i-a<=Math.ceil(n*.045)&&Math.abs(out[a-1]-out[i])<=5){const v=Math.max(0,Math.min(out[a-1],out[i])-2);for(let k=a;k<i;k++)out[k]=v;}}
  return out;
 }
 const T=edge(0),R=edge(1),B=edge(2),L=edge(3);
 const support=a=>a.reduce((n,v)=>n+(v>0),0)/a.length;
 if(support(T)<.45||support(B)<.45||Math.max(support(L),support(R))<.20)return null;
 if(Math.min(support(L),support(R))>.88)return null;
 const central=a=>Array.from(a.slice(Math.floor(a.length*.10),Math.ceil(a.length*.90)));
 // Top/bottom global trimming only with overwhelming warm-floor evidence, including corners.
 const trim=(a,side)=>{const votes=central(a).filter(v=>v>0).sort((a,b)=>a-b);if(votes.length<.85*central(a).length)return 0;let n=Math.max(0,votes[Math.floor(votes.length*.05)]-2);for(;n>0;n--){let warm=0,total=0;for(let y=0;y<n;y++)for(let x=0;x<tw;x++){warm+=c[(side===0?y:th-1-y)*tw+x]>=cut;total++;}if(warm/total>=.94)return n;}return 0;};
 const top=trim(T,0),bottom=trim(B,2);
 if(top+bottom<3)return null;
 const scale=Math.min(1,maxSide/Math.max(w,h)),ow=Math.round(w*scale),oh=Math.round(h*scale);
 const y0=Math.floor(top*(oh-1)/(th-1)),y1=oh-1-Math.floor(bottom*(oh-1)/(th-1));
 if(y1-y0<oh*.60)return null;
 return {T,R,B,L,tw,th,c,cut,y0,y1,ow,oh,support:[support(T),support(R),support(B),support(L)]};
}

function clipRaster(out,mask,bands,maxSide){
 const {T,R,B,L,tw,th,c,cut}=mask,{width:w,height:h,data:src}=out;
 const at=(a,x)=>{x=Math.max(0,Math.min(a.length-1,x));const i=Math.floor(x),j=Math.min(i+1,a.length-1),f=x-i;return a[i]*(1-f)+a[j]*f;};
 function extend(a,side){const n=a.length,b=Float64Array.from(a);for(let i=0;i<n;i++){if(b[i]>0)continue;let near=-1;for(let d=1;d<=Math.ceil(n*.14);d++){if(i-d>=0&&a[i-d]>0){near=i-d;break;}if(i+d<n&&a[i+d]>0){near=i+d;break;}}if(near<0)continue;const goal=Math.floor(a[near]);let j=0;for(;j<goal;j++){const idx=side===0?j*tw+i:side===2?(th-1-j)*tw+i:side===3?i*tw+j:i*tw+tw-1-j;if(c[idx]<cut)break;}b[i]=Math.max(0,j-2);}return b;}
 // Smooth towards the exterior only; never deepen a crop beyond the observed strip.
 const smooth=(a,slope)=>{const b=Float64Array.from(a);for(let i=1;i<b.length;i++)b[i]=Math.min(b[i],b[i-1]+slope);for(let i=b.length-2;i>=0;i--)b[i]=Math.min(b[i],b[i+1]+slope);const r=new Float64Array(b.length);for(let i=0;i<b.length;i++){let sum=0,n=0;for(let j=Math.max(0,i-4);j<=Math.min(b.length-1,i+4);j++){sum+=b[j];n++;}r[i]=Math.min(b[i],sum/n);}return r;};
 const l=smooth(extend(L,3),.22),r=smooth(extend(R,1),.22),t=extend(T,0),b=extend(B,2);
 const sx=(u,y)=>at(l,y)+u*(tw-1-at(l,y)-at(r,y));
 const tt=new Float64Array(tw),bb=new Float64Array(tw);
 for(let x=0;x<tw;x++){const u=x/(tw-1);for(let y=0;y<th*.23;y++){if(y>=at(t,sx(u,y))-1)break;tt[x]=y+1;}for(let y=0;y<th*.23;y++){if(y>=at(b,sx(u,th-1-y))-1)break;bb[x]=y+1;}}
 const top=smooth(tt,.12),bottom=smooth(bb,.12);
 const mean=a=>a.reduce((s,v)=>s+v,0)/a.length,dx=mean(l)+mean(r),dy=mean(top)+mean(bottom);
 if(dx/tw+dy/th<.008||dx/tw+dy/th>.30)return null;
 const scale=Math.min(1,maxSide/Math.max(w,h)),width=Math.round(w*(1-dx/(tw-1))*scale),height=Math.round(h*(1-dy/(th-1))*scale);if(width<32||height<32)return null;const data=new Uint8Array(width*height*4);
 // Monotonic separable inverse map; every output pixel samples captured data.
 for(let x=0;x<width;x++){const u=x/(width-1),lo=at(top,u*(tw-1)),hi=th-1-at(bottom,u*(tw-1));for(let y=0;y<height;y++){const ty=lo+(hi-lo)*y/(height-1),tx=sx(u,ty),xx=Math.max(0,Math.min(w-1,tx*(w-1)/(tw-1))),yy=Math.max(0,Math.min(h-1,ty*(h-1)/(th-1))),ix=Math.floor(xx),iy=Math.floor(yy),jx=Math.min(w-1,ix+1),jy=Math.min(h-1,iy+1),fx=xx-ix,fy=yy-iy,i=(y*width+x)*4;for(let k=0;k<3;k++)data[i+k]=Math.round((src[(iy*w+ix)*4+k]*(1-fx)+src[(iy*w+jx)*4+k]*fx)*(1-fy)+(src[(jy*w+ix)*4+k]*(1-fx)+src[(jy*w+jx)*4+k]*fx)*fy);data[i+3]=255;}}
 const edge=(u,v)=>{const lo=at(top,u*(tw-1)),hi=th-1-at(bottom,u*(tw-1)),y=lo+(hi-lo)*v;return [sx(u,y)/(tw-1),y/(th-1)];};
 const source_boundary=[];for(let i=0;i<=32;i++)source_boundary.push(edge(i/32,0));for(let i=1;i<=32;i++)source_boundary.push(edge(1,i/32));for(let i=31;i>=0;i--)source_boundary.push(edge(i/32,1));for(let i=31;i>0;i--)source_boundary.push(edge(0,i/32));
 return {width,height,data,cropped:true,source_boundary,geometry_source:"clipped_paper_mesh",quality:"boundary_uncertain",paper_extent:false,captured_extent_only:true,missing_fraction:0,fold_bands:0,deskew_degrees:0};
}

// V15: independent observed-paper extent, after existing verified scan modes.
function observedPaperBox(src,proposal,maxSide=1100){
 const {width:w,height:h,data}=src,s=Math.min(1,460/Math.max(w,h)),tw=Math.round(w*s),th=Math.round(h*s),n=tw*th;if(tw<60||th<60)return null;
 const chroma=new Float32Array(n),luma=new Float32Array(n),inside=[];
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const i=(Math.round(y*(h-1)/(th-1))*w+Math.round(x*(w-1)/(tw-1)))*4,r=data[i],g=data[i+1],b=data[i+2],j=y*tw+x;chroma[j]=(r-g)/Math.max(40,r+g);luma[j]=.299*r+.587*g+.114*b;if(x>tw*.22&&x<tw*.78&&y>th*.28&&y<th*.64)inside.push(chroma[j]);}
 inside.sort((a,b)=>a-b);const paper=inside[Math.floor(inside.length*.5)],cut=Math.max(.042,paper+.032);if(paper>.025)return null;
 const mask=new Uint8Array(n),solid=new Uint8Array(n),sum=new Int32Array((tw+1)*(th+1)),stride=tw+1;
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const j=y*tw+x;mask[j]=chroma[j]<cut&&luma[j]>=45?1:0;const k=(y+1)*stride+x+1;sum[k]=mask[j]+sum[k-1]+sum[k-stride]-sum[k-stride-1];}
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const l=Math.max(0,x-2),r=Math.min(tw,x+3),t=Math.max(0,y-2),b=Math.min(th,y+3);solid[y*tw+x]=(sum[b*stride+r]-sum[t*stride+r]-sum[b*stride+l]+sum[t*stride+l])>=(r-l)*(b-t)*.64?1:0;}
 let seed=-1,dist=Infinity;for(let y=Math.floor(th*.32);y<th*.68;y++)for(let x=Math.floor(tw*.32);x<tw*.68;x++){const d=(x-tw/2)**2+(y-th/2)**2;if(solid[y*tw+x]&&d<dist){seed=y*tw+x;dist=d;}}if(seed<0)return null;
 const q=new Int32Array(n),seen=new Uint8Array(n);let head=0,tail=0;const push=i=>{if(solid[i]&&!seen[i]){seen[i]=1;q[tail++]=i;}};push(seed);
 let xmin=tw,xmax=-1,ymin=th,ymax=-1;const row=new Int32Array(th),col=new Int32Array(tw);
 while(head<tail){const i=q[head++],x=i%tw,y=Math.floor(i/tw);xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);ymin=Math.min(ymin,y);ymax=Math.max(ymax,y);row[y]++;col[x]++;if(x>0)push(i-1);if(x<tw-1)push(i+1);if(y>0)push(i-tw);if(y<th-1)push(i+tw);}
 const bw=xmax-xmin+1,bh=ymax-ymin+1;if(bw<tw*.48||bh<th*.45||tail<.30*n||tail/(bw*bh)<.67)return null;
 const guard=Math.max(3,Math.round(Math.min(tw,th)*.013));
 const bounds=[Math.max(0,xmin-guard),Math.max(0,ymin-guard),Math.min(tw-1,xmax+guard),Math.min(th-1,ymax+guard)];
 if(proposal.page_complete&&Array.isArray(proposal.corners)&&proposal.corners.length===4&&proposal.corners.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=1000&&p.y>=0&&p.y<=1000)){
  bounds[0]=Math.min(bounds[0],Math.max(0,Math.floor(Math.min(...proposal.corners.map(p=>p.x))*(tw-1)/1000)-guard));bounds[1]=Math.min(bounds[1],Math.max(0,Math.floor(Math.min(...proposal.corners.map(p=>p.y))*(th-1)/1000)-guard));bounds[2]=Math.max(bounds[2],Math.min(tw-1,Math.ceil(Math.max(...proposal.corners.map(p=>p.x))*(tw-1)/1000)+guard));bounds[3]=Math.max(bounds[3],Math.min(th-1,Math.ceil(Math.max(...proposal.corners.map(p=>p.y))*(th-1)/1000)+guard));
 }
 function safe(side){const horizontal=side===1||side===3,start=horizontal?xmin:ymin,end=horizontal?xmax:ymax,len=horizontal?th:tw,d=side===0?bounds[0]:side===1?bounds[1]:side===2?tw-1-bounds[2]:th-1-bounds[3];if(d<guard)return false;let total=0,warm=0,near=0,nearWarm=0;for(let i=start;i<=end;i++)for(let j=0;j<d;j++){const k=horizontal?(side===1?j:len-1-j)*tw+i:i*tw+(side===0?j:len-1-j);const good=chroma[k]>=cut;total++;warm+=good;if(j>=Math.max(0,d-Math.max(6,Math.round(d*.35)))){near++;nearWarm+=good;}}return warm/total>=.78&&nearWarm/near>=.83;}
 if(!safe(0))bounds[0]=0;if(!safe(1))bounds[1]=0;if(!safe(2))bounds[2]=tw-1;if(!safe(3))bounds[3]=th-1;
 const [l,t,r,b]=bounds,removed=1-(r-l+1)*(b-t+1)/n;if(removed<.025||removed>.53)return null;
 const x0=Math.floor(l*(w-1)/(tw-1)),y0=Math.floor(t*(h-1)/(th-1)),x1=Math.ceil(r*(w-1)/(tw-1)),y1=Math.ceil(b*(h-1)/(th-1));
 return {x0,y0,x1,y1,removed,bounds,component:[xmin,ymin,xmax,ymax]};
}
function rasterPaperBox(src,box,maxSide){
 const {x0,y0,x1,y1}=box,sw=x1-x0+1,sh=y1-y0+1,s=Math.min(1,maxSide/Math.max(sw,sh)),width=Math.round(sw*s),height=Math.round(sh*s);
 if(width<32||height<32)return null;
 const data=new Uint8Array(width*height*4);
 for(let y=0;y<height;y++){const yy=y0+y*(sh-1)/(height-1),iy=Math.floor(yy),jy=Math.min(y1,iy+1),fy=yy-iy;for(let x=0;x<width;x++){const xx=x0+x*(sw-1)/(width-1),ix=Math.floor(xx),jx=Math.min(x1,ix+1),fx=xx-ix,k=(y*width+x)*4;for(let c=0;c<4;c++)data[k+c]=Math.round((src.data[(iy*src.width+ix)*4+c]*(1-fx)+src.data[(iy*src.width+jx)*4+c]*fx)*(1-fy)+(src.data[(jy*src.width+ix)*4+c]*(1-fx)+src.data[(jy*src.width+jx)*4+c]*fx)*fy);}}
 return {width,height,data,cropped:true,source_boundary:[[x0/(src.width-1),y0/(src.height-1)],[x1/(src.width-1),y0/(src.height-1)],[x1/(src.width-1),y1/(src.height-1)],[x0/(src.width-1),y1/(src.height-1)]],geometry_source:"observed_paper_box",quality:"boundary_uncertain",paper_extent:false,captured_extent_only:true,missing_fraction:0,fold_bands:0,deskew_degrees:0};
}

export function correctPixels(src,proposal,maxSide=1440){
 if(!Number.isSafeInteger(src.width)||!Number.isSafeInteger(src.height)||src.width<32||src.height<32||src.width*src.height>8_000_000||src.data.length!==src.width*src.height*4)throw Error("IMAGE_DIMENSIONS");
 // Use multiple printed grid lines for projective axes; four separately observed
 // outer paper transitions determine the actual page extent. Never crop to table.
 if(proposal.rotation===0||proposal.rotation==null){
  const scan=gridPage(src);
  if(scan&&validQuad(scan.corners.map(p=>({x:(p.x+35)/1.07,y:(p.y+35)/1.07})))&&
   (!proposal.page_complete||!validQuad(proposal.corners)||scan.corners.every((p,i)=>Math.hypot(p.x-proposal.corners[i].x,p.y-proposal.corners[i].y)<=200))){
   const candidate=warpPixels(src,{corners:scan.corners,page_complete:true,rotation:0,grid_verified:true,raw_pixels:true},maxSide);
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
 if(upright&&(bands||gridPage(src))){const mesh=curvedPaper(src,maxSide);if(mesh)return {...mesh,residual_degrees:lineAngle(thumbnail(mesh)),fold_bands:bands?.length||0};}
 let out=rawFullFrame(src,proposal.rotation,maxSide);
 if(bands){const partial=clippedPaper(src,maxSide);if(partial){const scan=clipRaster(src,partial,bands,maxSide);if(scan)return {...scan,residual_degrees:lineAngle(thumbnail(scan))};}}
 if(upright){const box=observedPaperBox(src,proposal,maxSide);if(box){const scan=rasterPaperBox(src,box,maxSide);if(scan)return {...scan,residual_degrees:lineAngle(thumbnail(scan))};}}
 if(bands){const fixed=foldRaster(out,bands,maxSide);if(fixed)return {...lightSharpen(fixed),residual_degrees:lineAngle(thumbnail(fixed))};}
 const residual=lineAngle(thumbnail(out));
 return {...lightSharpen(out),geometry_source:"full_frame",quality:"boundary_uncertain",residual_degrees:residual,deskew_degrees:0};
}

// V13 post-geometry color-only correction. No resampling or generated content.
export function enhanceDocumentScan(img){
 const {width:w,height:h,data:src}=img, data=new Uint8Array(src), clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),lum=(r,g,b)=>.299*r+.587*g+.114*b;
 const nx=Math.min(42,Math.max(4,Math.round(w/23))),ny=Math.min(54,Math.max(4,Math.round(h/23))),n=nx*ny,tiles=new Float32Array(n),cr=new Float32Array(n),cb=new Float32Array(n),valid=new Uint8Array(n);
 let count=0;
 for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
  const a=[];for(let j=0;j<9;j++)for(let i=0;i<9;i++){
   const p=(Math.min(h-1,Math.floor((y+(j+.5)/9)*h/ny))*w+Math.min(w-1,Math.floor((x+(i+.5)/9)*w/nx)))*4,r=src[p],g=src[p+1],b=src[p+2],v=lum(r,g,b);
   if(v>=45&&Math.max(r,g,b)-Math.min(r,g,b)<=55&&r-g<24)a.push([v,r-g,b-g]);
  }
  if(a.length<20)continue;a.sort((a,b)=>a[0]-b[0]);const q=a[Math.floor((a.length-1)*.72)],k=y*nx+x;tiles[k]=q[0];cr[k]=q[1];cb[k]=q[2];valid[k]=1;count++;
 }
 if(count<n*.40)return {...img,color_enhancement:'skipped_low_paper_evidence'};
 for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){const k=y*nx+x;if(valid[k])continue;let s=0,r=0,b=0,m=0;for(let d=1;d<=5&&!m;d++)for(let j=Math.max(0,y-d);j<=Math.min(ny-1,y+d);j++)for(let i=Math.max(0,x-d);i<=Math.min(nx-1,x+d);i++){const k=j*nx+i;if(valid[k]){s+=tiles[k];r+=cr[k];b+=cb[k];m++;}}tiles[k]=m?s/m:230;cr[k]=m?r/m:0;cb[k]=m?b/m:0;}
 const at=(a,x,y)=>{const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,k=j*nx+i,kx=Math.min(nx-1,i+1),ky=Math.min(ny-1,j+1);return (a[k]*(1-u)+a[j*nx+kx]*u)*(1-v)+(a[ky*nx+i]*(1-u)+a[ky*nx+kx]*u)*v;};
 for(let y=0;y<h;y++){const ty=clamp((y+.5)*ny/h-.5,0,ny-1);for(let x=0;x<w;x++){
  const tx=clamp((x+.5)*nx/w-.5,0,nx-1),i=(y*w+x)*4,r=src[i],g=src[i+1],b=src[i+2],v=lum(r,g,b),bg=at(tiles,tx,ty),gain=clamp(230/Math.max(55,bg),.94,2.45);
  const raw=v*gain,light=raw<=222?raw:222+30*(1-Math.exp(-(raw-222)/30));
  const weight=clamp(v/Math.max(55,bg),0,1),chroma=clamp(gain,.95,1.55),dr=(r-g-at(cr,tx,ty)*.72*weight)*chroma,db=(b-g-at(cb,tx,ty)*.72*weight)*chroma;
  const green=light-.299*dr-.114*db;data[i]=Math.round(clamp(green+dr,0,255));data[i+1]=Math.round(clamp(green,0,255));data[i+2]=Math.round(clamp(green+db,0,255));
 }}
 return {...img,data,color_enhancement:'adaptive_paper_v13'};
}

// V14: edge-aware illumination normalization after geometry; no inpainting or resampling.
export function flattenDocumentLighting(img){
 const {width:w,height:h,data:src}=img,clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),lum=(r,g,b)=>.299*r+.587*g+.114*b;
 const step=Math.max(2,Math.ceil(Math.max(w,h)/620)),sw=Math.ceil(w/step),sh=Math.ceil(h/step),n=sw*sh,gray=new Float32Array(n);
 let eligible=0;
 for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){let a=[];for(let j=y*step;j<Math.min(h,(y+1)*step);j++)for(let i=x*step;i<Math.min(w,(x+1)*step);i++){const k=(j*w+i)*4,r=src[k],g=src[k+1],b=src[k+2];a.push(lum(r,g,b));if(Math.max(r,g,b)-Math.min(r,g,b)<55&&r-g<24&&lum(r,g,b)>45)eligible++;}a.sort((a,b)=>a-b);gray[y*sw+x]=a[Math.floor((a.length-1)*.5)];}
 if(eligible<w*h*.4)return {...img,color_enhancement:'skipped_low_paper_evidence'};
 // Closing estimates illumination by bridging narrow ink strokes, not broad shadows.
 const radius=Math.max(3,Math.round(Math.min(sw,sh)*.012));
 function filter(a,vertical,max){const b=new Float32Array(n);for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){let v=max?0:255;for(let k=-radius;k<=radius;k++){const i=vertical?clamp(y+k,0,sh-1)*sw+x:y*sw+clamp(x+k,0,sw-1);v=max?Math.max(v,a[i]):Math.min(v,a[i]);}b[y*sw+x]=v;}return b;}
 const closed=filter(filter(filter(filter(gray,false,true),true,true),false,false),true,false),bg=new Float32Array(n);
 // Light edge-aware smoothing, avoiding blending lit paper into the shadow boundary.
 for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){let sum=0,weight=0;const c=closed[y*sw+x];for(let j=Math.max(0,y-2);j<=Math.min(sh-1,y+2);j++)for(let i=Math.max(0,x-2);i<=Math.min(sw-1,x+2);i++){const v=closed[j*sw+i],q=1/(1+(v-c)**2/100+(i-x)**2+(j-y)**2);sum+=v*q;weight+=q;}bg[y*sw+x]=sum/weight;}
 const data=new Uint8Array(src),at=(x,y)=>{const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,k=j*sw+i,kx=Math.min(sw-1,i+1),ky=Math.min(sh-1,j+1);return (bg[k]*(1-u)+bg[j*sw+kx]*u)*(1-v)+(bg[ky*sw+i]*(1-u)+bg[ky*sw+kx]*u)*v;};
 // Global paper chroma estimate, without treating colored ink as paper.
 const rs=[],bs=[];for(let y=0;y<h;y+=7)for(let x=0;x<w;x+=7){const k=(y*w+x)*4,r=src[k],g=src[k+1],b=src[k+2],v=lum(r,g,b),p=at(clamp((x+.5)/step-.5,0,sw-1),clamp((y+.5)/step-.5,0,sh-1));if(v>70&&v/p>.91&&Math.max(r,g,b)-Math.min(r,g,b)<40&&r-g<20){rs.push((r-g)/Math.max(v,1));bs.push((b-g)/Math.max(v,1));}}
 const med=a=>a.length?(a.sort((a,b)=>a-b),a[Math.floor(a.length/2)]):0,rc=med(rs),bc=med(bs);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4,r=src[i],g=src[i+1],b=src[i+2],v=lum(r,g,b),paper=at(clamp((x+.5)/step-.5,0,sw-1),clamp((y+.5)/step-.5,0,sh-1));
 const gain=clamp(234/Math.max(50,paper),.94,2.65),raw=v*gain,light=raw<=234?raw:234+17*(1-Math.exp(-(raw-234)/17));
 const chroma=clamp(gain,.94,1.65),dr=(r-g-rc*v*.8)*chroma,db=(b-g-bc*v*.8)*chroma,green=light-.299*dr-.114*db;
 data[i]=Math.round(clamp(green+dr,0,255));data[i+1]=Math.round(clamp(green,0,255));data[i+2]=Math.round(clamp(green+db,0,255));}
 return {...img,data,color_enhancement:'edge_aware_lighting_v14'};
}

function cropAudit(src,poly,proposal){
 if(!Array.isArray(poly)||poly.length<4||poly.some(p=>!Number.isFinite(p[0])||!Number.isFinite(p[1])))return "MISSING_SOURCE_BOUNDARY";
 // Point-in-polygon with a small tolerance for raster sampling.
 const inside=(x,y,pad=0)=>{let hit=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[j],b=poly[i],dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/Math.max(1e-12,dx*dx+dy*dy)));if((x-a[0]-t*dx)**2+(y-a[1]-t*dy)**2<=pad*pad)return true;if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])hit=!hit;}return hit;};
 if(proposal?.page_complete&&Array.isArray(proposal.corners)&&proposal.corners.length===4){const c=proposal.corners.map(p=>[p.x/1000,p.y/1000]);for(let i=0;i<4;i++)for(let j=0;j<=16;j++){const a=c[i],b=c[(i+1)%4],t=j/16;if(!inside(a[0]*(1-t)+b[0]*t,a[1]*(1-t)+b[1]*t,.012))return "PROPOSED_PAPER_OUTSIDE_CROP";}}
 const {width:w,height:h,data}=src,step=Math.max(1,Math.floor(Math.min(w,h)/340)),get=(x,y)=>{const i=(y*w+x)*4;return [data[i],data[i+1],data[i+2]];},lum=c=>.299*c[0]+.587*c[1]+.114*c[2];
 let removed=0,paper=0,ink=0;const bins=new Uint16Array(36);
 for(let y=step*2;y<h-step*2;y+=step)for(let x=step*2;x<w-step*2;x+=step){if(inside(x/(w-1),y/(h-1),.003))continue;removed++;const c=get(x,y),v=lum(c),n=[get(x-step*2,y),get(x+step*2,y),get(x,y-step*2),get(x,y+step*2)];
  const pale=a=>lum(a)>85&&Math.abs(a[0]-a[1])<20&&Math.max(...a)-Math.min(...a)<62;
  const near=n.filter(pale).length;
  if(pale(c))paper++;
  const blue=c[2]-c[0]>12&&c[1]-c[0]>3&&v<220,red=c[0]-c[1]>23&&c[0]-c[2]>15&&near>=2;
  const stroke=near>=2&&Math.max(...n.map(lum))-v>=17;
  if((blue&&near>=1)||red||stroke){ink++;const k=Math.min(5,Math.floor(y/h*6))*6+Math.min(5,Math.floor(x/w*6));bins[k]++;}
 }
 if(ink>=12&&bins.some(v=>v>=6))return "POSSIBLE_INK_OUTSIDE_CROP";
 if(removed>=40&&paper/removed>.22)return "POSSIBLE_PAPER_OUTSIDE_CROP";
 return null;
}
function rawFullFrame(src,rotation,maxSide){
 const w=src.width,h=src.height,s=Math.min(1,maxSide/Math.max(w,h)),ow=Math.round(w*s),oh=Math.round(h*s),rot=[90,180,270].includes(rotation)?rotation:0,width=rot===90||rot===270?oh:ow,height=rot===90||rot===270?ow:oh,data=new Uint8Array(width*height*4);
 for(let y=0;y<oh;y++)for(let x=0;x<ow;x++){const sx=x*(w-1)/(ow-1),sy=y*(h-1)/(oh-1),ix=Math.floor(sx),iy=Math.floor(sy),jx=Math.min(w-1,ix+1),jy=Math.min(h-1,iy+1),fx=sx-ix,fy=sy-iy,ox=rot===90?oh-1-y:rot===180?ow-1-x:rot===270?y:x,oy=rot===90?x:rot===180?oh-1-y:rot===270?ow-1-x:y,k=(oy*width+ox)*4;for(let c=0;c<3;c++)data[k+c]=Math.round((src.data[(iy*w+ix)*4+c]*(1-fx)+src.data[(iy*w+jx)*4+c]*fx)*(1-fy)+(src.data[(jy*w+ix)*4+c]*(1-fx)+src.data[(jy*w+jx)*4+c]*fx)*fy);data[k+3]=255;}
 return {width,height,data,cropped:false,geometry_source:"full_frame",quality:"boundary_uncertain",paper_extent:false,missing_fraction:0,deskew_degrees:0};
}
function lightingAudit(before,after){
 const {width:w,height:h,data:a}=before,b=after.data;if(w!==after.width||h!==after.height||a.length!==b.length)return "LIGHTING_DIMENSIONS_CHANGED";
 const step=Math.max(1,Math.floor(Math.min(w,h)/300)),lum=(d,i)=>.299*d[i]+.587*d[i+1]+.114*d[i+2];let edges=0,lost=0,ink=0,washed=0;
 for(let y=2*step;y<h-2*step;y+=step)for(let x=2*step;x<w-2*step;x+=step){const i=(y*w+x)*4,v=lum(a,i),q=lum(b,i);const nbr=[i-4*step,i+4*step,i-4*w*step,i+4*w*step],d=Math.max(...nbr.map(j=>lum(a,j)))-v,dd=Math.max(...nbr.map(j=>lum(b,j)))-q;
 if(d>=12&&d<=120&&v<220){edges++;if(dd<Math.max(3,d*.35))lost++;}
 if(a[i+2]-a[i]>18||a[i]-a[i+1]>28&&a[i]-a[i+2]>20){ink++;if(Math.max(b[i],b[i+1],b[i+2])-Math.min(b[i],b[i+1],b[i+2])<6)washed++;}
 }
 return (edges>100&&lost/edges>.12)||(ink>100&&washed/ink>.10)?"CONTRAST_LOSS":null;
}
export function inspectDocumentScan(src,proposal,maxSide=1100,lightOnly=false){
 let candidate=lightOnly?rawFullFrame(src,proposal.rotation,maxSide):correctPixels(src,proposal,maxSide);
 let reason=candidate.cropped?cropAudit(src,candidate.source_boundary,proposal):null;
 if(reason){candidate=rawFullFrame(src,proposal.rotation,maxSide);}
 const lit=flattenDocumentLighting(candidate);
 const contrast=lightingAudit(candidate,lit);
 let out=contrast?{...candidate,color_enhancement:"retained_raw_contrast"}:lit;
 const quality_inspection=reason?"crop_rejected":contrast?"lighting_rejected":lightOnly?"resource_safe_full_frame":"passed";
 return {...out,quality:reason||contrast||lightOnly?"boundary_uncertain":out.quality,quality_inspection,quality_reason:reason||contrast||(lightOnly?"RESOURCE_SAFE_FULL_FRAME":null)};
}
