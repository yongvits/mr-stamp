// Enhance blurred high-contrast print edges, leaving the actual camera
// image and the continuity tracker untouched.
export function detailFrame(src,w,h,strength=1.15){
 const n=w*h,luma=new Uint8Array(n),out=new Uint8Array(n*4);
 for(let j=0,i=0;j<n;j++,i+=4)luma[j]=(77*src[i]+150*src[i+1]+29*src[i+2])>>8;
 for(let y=0;y<h;y++){
  const row=y*w,ya=Math.max(0,y-2)*w,yb=Math.min(h-1,y+2)*w;
  for(let x=0;x<w;x++){
   const p=row+x,g=luma[p];
   const avg=(luma[ya+x]+luma[yb+x]+luma[row+Math.max(0,x-2)]+luma[row+Math.min(w-1,x+2)])*.25;
   const d=g-avg,c=Math.max(0,Math.min(255,Math.round(g+(Math.abs(d)<3?0:strength*d))));
   const i=p*4;out[i]=out[i+1]=out[i+2]=c;out[i+3]=255;
  }
 }
 return out;
}
