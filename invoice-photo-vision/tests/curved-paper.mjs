import fs from "node:fs";
import assert from "node:assert/strict";
const source=fs.readFileSync(new URL("../image-core.js",import.meta.url),"utf8");
const body=source.slice(source.indexOf("function curvedPaper("),source.indexOf("export function correctPixels"));
const curvedPaper=new Function(body+"\nreturn curvedPaper;")();
function fixture(mode){
 const width=320,height=440,data=new Uint8Array(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){let l=20+Math.round(5*Math.sin(y/60)),r=292+Math.round(10*Math.sin(y/43)),t=30+Math.round(4*Math.sin(x/55)),b=410+Math.round(4*Math.sin(x/65));if(mode==="clipped")l=0;if(mode==="blank")r=-1;
 const p=x>=l&&x<=r&&y>=t&&y<=b,ink=p&&x>45&&x<270&&y>115&&y<290&&((y-115)%20<2||(x-45)%42<2),shadow=p&&y>250&&x>145;
 data.set(p?(ink?[30,65,125,255]:shadow?[120,115,106,255]:[215,210,195,255]):[190,140,120,255],(y*width+x)*4);}
 return {width,height,data};
}
assert.ok(curvedPaper(fixture("curve"))?.cropped);
assert.equal(curvedPaper(fixture("clipped")),null);
assert.equal(curvedPaper(fixture("blank")),null);
console.log("3 curved paper checks passed");
