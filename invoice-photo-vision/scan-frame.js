// Scanner presentation: place the complete rectified raster on a clean canvas.
// No content segmentation, interpolation, redrawing, or additional cropping.
export function frameScan(page){
 if(["clipped_paper_mask","clipped_paper_mesh","observed_paper_box"].includes(page.geometry_source))return {...page,scan_mode:"partial_original",scan_margin:0,paper_extent:false};
 if(!page.cropped||page.quality!=="cropped")return {...page,scan_mode:"enhanced_original"};
 // A grid-rectified sheet already is the frame. Export that exact raster.
 // No additional white canvas or second geometric transformation.
 if(["grid_paper_edges","curved_paper_mesh"].includes(page.geometry_source))return {...page,scan_mode:"framed_original",scan_margin:0,paper_extent:true};
 const {width:w,height:h,data:src}=page;
 if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<32||h<32||w*h>8_000_000||src.length!==w*h*4)throw Error("SCAN_DIMENSIONS");
 // Tight, uniform scanner margin; never add diagonal canvas wedges.
 const margin=Math.max(4,Math.round(Math.min(w,h)*.012));
 const width=w+2*margin,height=h+2*margin,data=new Uint8Array(width*height*4);
 data.fill(255);
 for(let y=0;y<h;y++)data.set(src.subarray(y*w*4,(y+1)*w*4),((y+margin)*width+margin)*4);
 return {...page,width,height,data,scan_mode:"framed_original",scan_margin:margin};
}
