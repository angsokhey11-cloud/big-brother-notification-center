// Pixel-only document correction: no synthesis, handwriting or text rewriting.
export function correctPixels(src,proposal,maxSide=1440){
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
  const padded=p.map(q=>({x:Math.min(w-1,Math.max(0,cx+(q.x-cx)*1.04)),y:Math.min(h-1,Math.max(0,cy+(q.y-cy)*1.04))}));
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const pw=(dist(padded[0],padded[1])+dist(padded[3],padded[2]))/2,ph=(dist(padded[0],padded[3])+dist(padded[1],padded[2]))/2;
  if(pw>0.60*w&&ph>0.60*h&&pw/ph>0.45&&pw/ph<2.25){pts=padded;crop=true}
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
 const nx=10,ny=12,tiles=new Float32Array(nx*ny);
 for(let ty=0;ty<ny;ty++)for(let tx=0;tx<nx;tx++){
  const vals=[];
  for(let yy=0;yy<8;yy++)for(let xx=0;xx<8;xx++){
   const x=Math.min(w-1,Math.floor((tx+(xx+.5)/8)*w/nx)),y=Math.min(h-1,Math.floor((ty+(yy+.5)/8)*h/ny)),i=(y*w+x)*4;
   vals.push(.299*src.data[i]+.587*src.data[i+1]+.114*src.data[i+2]);
  }
  vals.sort((a,b)=>a-b);tiles[ty*nx+tx]=Math.max(100,vals[54]);
 }
 for(let y=0;y<oh;y++)for(let x=0;x<ow;x++){
  const u=x/Math.max(1,ow-1),v=y/Math.max(1,oh-1),z=1+g*u+k*v;
  const sx=clamp((ax*u+bx*v+a.x)/z,0,w-1),sy=clamp((ay*u+by*v+a.y)/z,0,h-1);
  const ix=Math.floor(sx),iy=Math.floor(sy),fx=sx-ix,fy=sy-iy;
  const i00=(iy*w+ix)*4,i10=(iy*w+Math.min(w-1,ix+1))*4,i01=(Math.min(h-1,iy+1)*w+ix)*4,i11=(Math.min(h-1,iy+1)*w+Math.min(w-1,ix+1))*4;
  const tx=clamp(sx/w*nx-.5,0,nx-1),ty=clamp(sy/h*ny-.5,0,ny-1),tx0=Math.floor(tx),ty0=Math.floor(ty),tx1=Math.min(nx-1,tx0+1),ty1=Math.min(ny-1,ty0+1),px=tx-tx0,py=ty-ty0;
  const bg=(tiles[ty0*nx+tx0]*(1-px)+tiles[ty0*nx+tx1]*px)*(1-py)+(tiles[ty1*nx+tx0]*(1-px)+tiles[ty1*nx+tx1]*px)*py;
  const gain=clamp(225/bg,1,1.42);
  const ox=rot===90?oh-1-y:rot===180?ow-1-x:rot===270?y:x,oy=rot===90?x:rot===180?oh-1-y:rot===270?ow-1-x:y,oi=(oy*dw+ox)*4;
  for(let ch=0;ch<3;ch++){
   const value=((src.data[i00+ch]*(1-fx)+src.data[i10+ch]*fx)*(1-fy)+(src.data[i01+ch]*(1-fx)+src.data[i11+ch]*fx)*fy);
   data[oi+ch]=Math.round(clamp(value*gain,0,255));
  }
  data[oi+3]=255;
 }
 return {width:dw,height:dh,data,cropped:crop};
}
