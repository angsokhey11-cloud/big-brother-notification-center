
// Small, bounded thumbnail analysis. No invented document corners or text.
const lim=(v,a,b)=>Math.max(a,Math.min(b,v));
function thumbnail(src){
 const w=src.width,h=src.height,s=Math.min(1,260/Math.max(w,h)),tw=Math.round(w*s),th=Math.round(h*s),d=new Uint8Array(tw*th*3);
 for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
  const i=(Math.min(h-1,Math.floor((y+.5)*h/th))*w+Math.min(w-1,Math.floor((x+.5)*w/tw)))*4,j=(y*tw+x)*3;
  d[j]=src.data[i];d[j+1]=src.data[i+1];d[j+2]=src.data[i+2];
 }return {w:tw,h:th,d};
}
function paperEdges(t){
 const {w,h,d}=t;
 const warm=(x,y)=>{const i=(y*w+x)*3;return d[i]-d[i+1]>23&&d[i]-d[i+2]>29&&d[i]>90;};
 // Look for a warm exterior run and non-warm paper immediately inside.
 function scan(side){
  const vert=side===0||side===2,n=vert?w:h,len=vert?h:w,pts=[];
  for(let i=Math.ceil(n*.12);i<n*.88;i+=2){
   const at=j=>vert?warm(i,side===0?j:len-1-j):warm(side===3?j:len-1-j,i);
   if(!at(0)||!at(1)||!at(2))continue;
   let j=3;
   for(;j<Math.min(len*.28,len-5);j++){
    if(!at(j)&&!at(j+1)&&!at(j+2)&&!at(j+3)&&!at(j+4))break;
   }
   if(j>=Math.min(len*.28,len-5))continue;
   pts.push([i,side===0||side===3?j:len-1-j]);
  }
  if(pts.length<Math.max(8,n*.15))return null;
  // Robust median slope from distributed pairs then median intercept.
  const slopes=[];for(let a=0;a<pts.length;a+=3)for(let b=a+4;b<pts.length;b+=5)if(pts[b][0]-pts[a][0]>n*.18)slopes.push((pts[b][1]-pts[a][1])/(pts[b][0]-pts[a][0]));
  if(!slopes.length)return null;slopes.sort((a,b)=>a-b);
  const m=slopes[Math.floor(slopes.length/2)];if(Math.abs(m)>.28)return null;
  const ints=pts.map(p=>p[1]-m*p[0]).sort((a,b)=>a-b),k=ints[Math.floor(ints.length/2)];
  if(pts.filter(p=>Math.abs(p[1]-m*p[0]-k)<=3).length<pts.length*.82)return null;
  return {m,k};
 }
 const a=scan(0),b=scan(1),c=scan(2),e=scan(3);
 if(!a||!b||!c||!e)return null;
 const meet=(horizontal,vertical)=>{const x=(vertical.m*horizontal.k+vertical.k)/(1-vertical.m*horizontal.m);return{x,y:horizontal.m*x+horizontal.k};};
 const pts=[meet(a,e),meet(a,b),meet(c,b),meet(c,e)];
 if(pts.some(p=>p.x<1||p.x>w-2||p.y<1||p.y>h-2))return null;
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
 const c=agrees?local:ai||(localValid?local:null);
 return {corners:c,page_complete:!!c,rotation:proposal.rotation,angle:c?0:lineAngle(t),source:c?(c===local?"local_edges":"ai_edges"):"full_frame"};
}
function deskewSafe(out,angle,maxSide){
 if(!angle)return out;
 const {width:w,height:h,data:src}=out,a=-angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
 const rw=Math.ceil(Math.abs(w*c)+Math.abs(h*s)),rh=Math.ceil(Math.abs(h*c)+Math.abs(w*s)),scale=Math.min(1,maxSide/Math.max(rw,rh));
 const dw=Math.round(rw*scale),dh=Math.round(rh*scale),data=new Uint8Array(dw*dh*4);data.fill(255);
 for(let y=0;y<dh;y++)for(let x=0;x<dw;x++){
  const dx=(x-(dw-1)/2)/scale,dy=(y-(dh-1)/2)/scale;
  const sx=dx*c+dy*s+(w-1)/2,sy=-dx*s+dy*c+(h-1)/2;
  if(sx<0||sy<0||sx>w-1||sy>h-1)continue;
  const ix=Math.floor(sx),iy=Math.floor(sy),fx=sx-ix,fy=sy-iy,i=(iy*w+ix)*4,j=(y*dw+x)*4,i1=(iy*w+Math.min(w-1,ix+1))*4,i2=(Math.min(h-1,iy+1)*w+ix)*4,i3=(Math.min(h-1,iy+1)*w+Math.min(w-1,ix+1))*4;
  for(let ch=0;ch<3;ch++)data[j+ch]=Math.round((src[i+ch]*(1-fx)+src[i1+ch]*fx)*(1-fy)+(src[i2+ch]*(1-fx)+src[i3+ch]*fx)*fy);
 }
 return {...out,width:dw,height:dh,data,deskew_degrees:angle};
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
  const padded=p.map(q=>({x:Math.min(w-1,Math.max(0,cx+(q.x-cx)*1.025)),y:Math.min(h-1,Math.max(0,cy+(q.y-cy)*1.025))}));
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
 const data=new Uint8Array(dw*dh*4);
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
  const sx=clamp((ax*u+bx*v+a.x)/z,0,w-1),sy=clamp((ay*u+by*v+a.y)/z,0,h-1);
  const ix=Math.floor(sx),iy=Math.floor(sy),fx=sx-ix,fy=sy-iy;
  const i00=(iy*w+ix)*4,i10=(iy*w+Math.min(w-1,ix+1))*4,i01=(Math.min(h-1,iy+1)*w+ix)*4,i11=(Math.min(h-1,iy+1)*w+Math.min(w-1,ix+1))*4;
  const tx=clamp(sx/w*nx-.5,0,nx-1),ty=clamp(sy/h*ny-.5,0,ny-1),tx0=Math.floor(tx),ty0=Math.floor(ty),tx1=Math.min(nx-1,tx0+1),ty1=Math.min(ny-1,ty0+1),px=tx-tx0,py=ty-ty0;
  const bg=(tiles[ty0*nx+tx0]*(1-px)+tiles[ty0*nx+tx1]*px)*(1-py)+(tiles[ty1*nx+tx0]*(1-px)+tiles[ty1*nx+tx1]*px)*py;
  const gain=clamp(231/bg,.96,1.70);
  const ox=rot===90?oh-1-y:rot===180?ow-1-x:rot===270?y:x,oy=rot===90?x:rot===180?oh-1-y:rot===270?ow-1-x:y,oi=(oy*dw+ox)*4;
  for(let ch=0;ch<3;ch++){
   const value=((src.data[i00+ch]*(1-fx)+src.data[i10+ch]*fx)*(1-fy)+(src.data[i01+ch]*(1-fx)+src.data[i11+ch]*fx)*fy);
   // Shared local luminance gain and modest channel correction preserve ink colors.
   const bright=value*gain*balance[ch];
   data[oi+ch]=Math.round(clamp(bright<200?bright+(bright-180)*.035:bright,0,255));
  }
  data[oi+3]=255;
 }
 return {width:dw,height:dh,data,cropped:crop};
}

export function correctPixels(src,proposal,maxSide=1440){
 if(!Number.isSafeInteger(src.width)||!Number.isSafeInteger(src.height)||src.width<32||src.height<32||src.width*src.height>8_000_000||src.data.length!==src.width*src.height*4)throw Error("IMAGE_DIMENSIONS");
 const g=prepareGeometry(src,proposal);
 let out=warpPixels(src,g,maxSide);
 // A perspective warp can leave residual tilt if the proposed corners are imprecise.
 // Re-measure the actual printed grid after the warp and keep every visible pixel.
 const residual=lineAngle(thumbnail(out));
 const angle=residual||(!out.cropped&&(!g.rotation||g.rotation===180)?g.angle:0);
 if(angle)out=deskewSafe(out,angle,maxSide);
 out=lightSharpen(out);
 return {...out,geometry_source:out.cropped?g.source:"full_frame",quality:out.cropped?"cropped":out.deskew_degrees?"deskewed_boundary_uncertain":"boundary_uncertain"};
}
