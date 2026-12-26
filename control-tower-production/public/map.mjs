// A small road map: picture tiles from the map service, trucks drawn on top. No other library.
const SIZE=256,MIN=5,MAX=17,clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
export const project=(lat,lon,z)=>{const s=SIZE*2**z,y=Math.sin(clamp(lat,-85,85)*Math.PI/180);return [(lon+180)/360*s,(.5-Math.log((1+y)/(1-y))/(4*Math.PI))*s]};
/** Zoom and centre that show every truck. */
export function fit(points,w,h){
 if(!points.length)return {z:6,x:project(-2.6,38,6)[0],y:project(-2.6,38,6)[1]};
 for(let z=14;z>=MIN;z--){const p=points.map(t=>project(t.lat,t.lon,z)),xs=p.map(a=>a[0]),ys=p.map(a=>a[1]),l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);if(r-l<=w-90&&b-t<=h-90||z===MIN)return {z,x:(l+r)/2,y:(t+b)/2}}
}
/** Trucks closer than a finger's width are drawn as one marker with a number. */
export function groups(points,z,gap=34){
 const out=[];for(const t of points){const [x,y]=project(t.lat,t.lon,z),g=out.find(g=>Math.hypot(g.x-x,g.y-y)<gap);if(g)g.items.push(t);else out.push({x,y,items:[t]})}return out;
}
const TOWNS=[['Mombasa',-4.05,39.66],['Voi',-3.39,38.57],['Mtito Andei',-2.69,38.17],['Nairobi',-1.29,36.82],['Naivasha',-.72,36.43],['Nakuru',-.3,36.07],['Eldoret',.52,35.27],['Malaba',.64,34.27],['Kampala',.32,32.58]];
export function mountMap(el,points,state,{tiles='',color,onTruck,onGroup}){
 const w=el.clientWidth||600,h=el.clientHeight||420;if(state.z==null)Object.assign(state,fit(points,w,h));
 el.innerHTML='<div class="maplayer"></div><div class="mapzoom"><button type="button" data-zoom="1" aria-label="Zoom in">+</button><button type="button" data-zoom="-1" aria-label="Zoom out">−</button><button type="button" data-zoom="0">Show all</button></div>'+(tiles?'<a class="mapcredit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>':'<span class="mapcredit">Roads appear on the real site</span>');
 const layer=el.firstChild;
 const draw=()=>{
  const left=state.x-w/2,top=state.y-h/2,n=2**state.z,node=(tag,cls,x,y)=>{const e=document.createElement(tag);e.className=cls;e.style.left=x+'px';e.style.top=y+'px';return e},all=[];
  if(tiles)for(let i=Math.floor(left/SIZE);i*SIZE<left+w;i++)for(let j=Math.floor(top/SIZE);j*SIZE<top+h;j++)if(j>=0&&j<n){
   const img=node('img','tile',Math.round(i*SIZE-left),Math.round(j*SIZE-top));img.alt='';img.draggable=false;
   // The map service asks to know which site uses it. It receives the site address and the area viewed, nothing about trucks.
   img.referrerPolicy='origin';img.onerror=()=>{if(!img.isConnected)return;img.remove();if(!el.querySelector('.roads-missing')){const notice=document.createElement('div');notice.className='roads-missing';notice.textContent='Road imagery unavailable. Check the truck list for positions.';el.append(notice)}};img.src=tiles.replace('{z}',state.z).replace('{x}',(i%n+n)%n).replace('{y}',j);all.push(img);
  }else;else for(const [name,lat,lon] of TOWNS){const [x,y]=project(lat,lon,state.z),e=node('span','town',x-left,y-top);e.textContent=name;all.push(e)}
  for(const g of groups(points,state.z)){
   const x=g.x-left,y=g.y-top;if(x<-20||y<-20||x>w+20||y>h+20)continue;const b=node('button','pin',x,y),one=g.items.length===1;
   b.type='button';b.style.background=one?color(g.items[0]):'#122637';b.textContent=one?'':g.items.length;b.classList.toggle('many',!one);
   const label=one?g.items[0].registration:g.items.length+' trucks';b.title=label;b.setAttribute('aria-label',label);
   if(one&&state.z>=10){const s=document.createElement('span');s.textContent=label;b.append(s)}
   b.onclick=()=>{if(dragged)return;if(one)return onTruck(g.items[0].id);if(state.z>=15)return onGroup(g.items);Object.assign(state,fit(g.items,w,h));if(groups(g.items,state.z).length===1&&state.z>=14)return onGroup(g.items);draw()};all.push(b);
  }
  layer.replaceChildren(...all);
 };
 const zoom=(d,px=w/2,py=h/2)=>{const z=clamp(state.z+d,MIN,MAX),k=2**(z-state.z);state.x=(state.x+px-w/2)*k-px+w/2;state.y=(state.y+py-h/2)*k-py+h/2;state.z=z;draw()};
 let from=null,dragged=false;
 el.querySelector('.mapzoom').onclick=e=>{const d=e.target.dataset.zoom;if(d===undefined)return;if(d==='0'){Object.assign(state,fit(points,w,h));draw()}else zoom(Number(d))};
 el.onpointerdown=e=>{if(e.target.closest('.mapzoom,.mapcredit'))return;from=[e.clientX,e.clientY,state.x,state.y];dragged=false};
 el.onpointermove=e=>{if(!from)return;const dx=e.clientX-from[0],dy=e.clientY-from[1];if(!dragged&&Math.hypot(dx,dy)<6)return;dragged=true;state.x=from[2]-dx;state.y=from[3]-dy;layer.style.transform='translate('+dx+'px,'+dy+'px)'};
 const drop=()=>{if(!from)return;from=null;layer.style.transform='';if(dragged){draw();setTimeout(()=>{dragged=false},0)}};
 el.onpointerup=drop;el.onpointerleave=drop;el.onpointercancel=drop;
 draw();
}
