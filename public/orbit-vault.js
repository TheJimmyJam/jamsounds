(function(){
"use strict";
// Sample the homepage sculpture's four smooth-unioned ellipsoids. Pulling vertices
// of this single skin gives the pointed fold the same normals and chrome as its root.
const sides=360, bands=38, rad=Math.PI/180;
const ring=(band,side)=>band*sides+(side+sides)%sides;
const rootBand=7;
const latitude=band=>(band-3)/(bands-4)*Math.PI*.5;
function ellipsoid(x,y,z,ox,oy,oz,rx,ry,rz){
  const a=(x-ox)/rx,b=(y-oy)/ry,c=(z-oz)/rz;
  const k=Math.sqrt(a*a+b*b+c*c);
  return k*(k-1)/Math.max(.0001,Math.sqrt((a/rx)**2+(b/ry)**2+(c/rz)**2));
}
function join(a,b,k){const h=Math.max(0,k-Math.abs(a-b))/k;return Math.min(a,b)-h*h*k*.25}
function field(x,y,z){
  x+=z*.15;y-=z*.16;
  let d=ellipsoid(x,y,z,-.27,.13,.02,.88,1.09,.57);
  d=join(d,ellipsoid(x,y,z,.49,-.24,.07,.74,.82,.57),.38);
  d=join(d,ellipsoid(x,y,z,-.28,-.68,.03,.66,.57,.48),.35);
  return join(d,ellipsoid(x,y,z,.15,.66,-.01,.65,.58,.48),.32);
}
let rest,indices;
function setup(){
  if(rest)return;
  rest=new Float32Array(sides*bands*3);
  indices=new Uint16Array((bands-1)*sides*6);
  let k=0;
  for(let j=0;j<bands;j++){
    const lat=latitude(j),r=Math.cos(lat);
    for(let i=0;i<sides;i++){
      const a=i*rad, x=r*Math.sin(a),y=r*Math.cos(a),z=Math.sin(lat);
      let low=0,high=1.9;
      for(let step=0;step<15;step++){
        const mid=(low+high)*.5;
        if(field(x*mid,y*mid,z*mid)<0)low=mid;else high=mid;
      }
      const v=3*ring(j,i);
      rest[v]=x*low;rest[v+1]=y*low;rest[v+2]=z*low;
      if(j<bands-1){
        const a=ring(j,i),b=ring(j,i+1),c=ring(j+1,i),d=ring(j+1,i+1);
        indices.set([a,c,b,b,c,d],k);k+=6;
      }
    }
  }
}
const wrap=angle=>((angle+540)%360)-180;
function aimDigits(value){
  const count=Array(10).fill(0),seen=Array(10).fill(0);
  for(const digit of value)count[+digit]++;
  const aims=Array.from(value,d=>{
    const digit=+d,n=count[digit],order=seen[digit]++;
    const lane=n===1?0:2*order/(n-1)-1;
    const center=digit*36, az=center*rad;
    // Use a wider patch of skin when neighboring numbers leave room.
    let gap=360;
    count.forEach((v,i)=>{if(v&&i!==digit)gap=Math.min(gap,Math.abs(wrap((i-digit)*36)))});
    const root=Math.round(center+lane*Math.min(13*(n-1),gap*.40,46));
    const landing=lane*Math.min(24*(n-1),69)*rad;
    // Different contact points on the SAME number's inner rim, in dial coordinates.
    const r=.82-.075*Math.cos(landing), lateral=.075*Math.sin(landing);
    return {digit,root,tipX:r*Math.sin(az)+lateral*Math.cos(az),tipY:r*Math.cos(az)-lateral*Math.sin(az)};
  });
  for(const a of aims){
    const nearest=aims.reduce((gap,b)=>a===b?gap:Math.min(gap,Math.abs(wrap(a.root-b.root))),180);
    a.width=Math.min(32,nearest*.86);
  }
  return aims;
}
function makeMesh(value,progress=[],time=0,keystroke=0){
  setup();
  const aims=aimDigits(value),size=.385+.0075*value.length,vertices=new Float32Array(rest.length);
  // Broad waves travel around the body at different rates. Transform the skin
  // first, then solve the digit pulls in dial coordinates to pin their ends.
  const freedom=1/(1+.16*value.length);
  const driftX=freedom*(.075*Math.sin(time*.91)+.027*Math.sin(time*1.63));
  const driftY=freedom*(.051*Math.sin(time*1.17+.3)+.023*Math.sin(time*.63));
  const roll=freedom*(.21*Math.sin(time*.95)+.072*Math.sin(time*1.72));
  const cosRoll=Math.cos(roll),sinRoll=Math.sin(roll);
  const stretch=1+freedom*.072*Math.sin(time*1.66)+keystroke*.043;
  const shear=.20*Math.sin(time*.96+.5)*freedom;
  const swellX=freedom*.096*Math.cos(time*1.34);
  const swellY=freedom*.096*Math.sin(time*1.34);
  const crestX=freedom*.044*Math.sin(time*1.78+.4);
  const crestY=freedom*.044*Math.cos(time*1.78+.4);
  const depthWave=.13*Math.sin(time*1.21);
  for(let k=0;k<rest.length;k+=3){
    const x=rest[k],y=rest[k+1],z=rest[k+2];
    const quad=x*x-y*y,cross=2*x*y;
    const swell=quad*swellX+cross*swellY;
    const crest=(x*quad-y*cross)*crestX+(y*quad+x*cross)*crestY;
    const radius=1+swell+crest;
    const localX=x*radius*stretch+shear*z;
    const localY=y*radius/stretch;
    vertices[k]=driftX+size*(cosRoll*localX-sinRoll*localY);
    vertices[k+1]=driftY+size*(sinRoll*localX+cosRoll*localY);
    vertices[k+2]=size*(z*(1-.65*swell)+depthWave*(x*.5+cross*.35));
  }
  for(let a=0;a<aims.length;a++){
    const aim=aims[a], center=(aim.root+360)%360,idx=ring(rootBand,center)*3;
    const dx=aim.tipX-vertices[idx],dy=aim.tipY-vertices[idx+1];
    const growth=progress[a]??1;
    for(let offset=-Math.ceil(aim.width);offset<=Math.ceil(aim.width);offset++){
      const across=Math.abs(offset)/aim.width;
      if(across>=1)continue;
      for(let j=0;j<bands;j++){
        const along=(latitude(j)-latitude(rootBand))/.85;
        const w=Math.max(0,1-Math.sqrt(across*across+along*along));
        if(!w)continue;
        const pull=growth*w**1.72, v=3*ring(j,center+offset);
        vertices[v]+=dx*pull;vertices[v+1]+=dy*pull;
        vertices[v+2]+=.115*pull;
      }
    }
  }
  const colors=new Uint8Array(rest.length);
  for(let j=0;j<bands;j++)for(let i=0;i<sides;i++){
    const p=3*ring(j,i),l=3*ring(j,i-1),r=3*ring(j,i+1);
    const down=3*ring(Math.max(0,j-1),i),up=3*ring(Math.min(bands-1,j+1),i);
    const ax=vertices[r]-vertices[l],ay=vertices[r+1]-vertices[l+1],az=vertices[r+2]-vertices[l+2];
    const bx=vertices[up]-vertices[down],by=vertices[up+1]-vertices[down+1],bz=vertices[up+2]-vertices[down+2];
    let nx=-(ay*bz-az*by),ny=-(az*bx-ax*bz),nz=-(ax*by-ay*bx);
    const len=Math.sqrt(nx*nx+ny*ny+nz*nz);
    if(len<1e-9){nx=0;ny=0;nz=1}else{nx/=len;ny/=len;nz/=len}
    // Reflect the homepage's rectangular softboxes and blue/cyan/green light.
    const rx=2*nz*nx,ry=2*nz*ny,rz=2*nz*nz-1;
    const key=Math.max(0,-.54*rx+.70*ry+.46*rz)**17;
    const strip=Math.exp(-(((rx*.85+ry*.27+.38+Math.sin(time)*.035)*12)**2))*Math.min(1,Math.max(0,rz+.5));
    const rim=(1-Math.max(0,nz))**3;
    const blue=Math.max(0,-.97*rx-.18*ry+.12*rz)**8;
    const green=Math.max(0,.94*rx+.25*ry+.21*rz)**10;
    const top=Math.max(0,.1*rx+.99*ry-.1*rz)**19;
    const white=.54*key+.79*strip+.22*top;
    const u=Math.min(1,Math.max(0,.5+vertices[p]/.85+vertices[p+1]*.18));
    const facing=.45+.55*Math.max(0,-.43*nx+.70*ny+.55*nz);
    colors[p]=Math.min(255,11+29*facing+white*175+rim*32);
    colors[p+1]=Math.min(255,22+facing*(33+61*u)+white*169+green*58+rim*29);
    colors[p+2]=Math.min(255,24+facing*(72-51*u)+white*177+blue*79+rim*28);
  }
  return {vertices,colors,indices,aims};
}
// The same triangles and vertex lighting are used on machines without WebGL.
function rasterize(mesh,size){
  const pixels=new Uint8ClampedArray(size*size*4),depth=new Float32Array(size*size).fill(-Infinity);
  const {vertices:v,colors:c,indices:t}=mesh;
  const screen=new Float32Array(v.length);
  for(let i=0;i<v.length;i+=3){
    screen[i]=(1+v[i])*size*.5;screen[i+1]=(1-v[i+1])*size*.5;
  }
  for(let i=0;i<t.length;i+=3){
    const a=t[i]*3,b=t[i+1]*3,d=t[i+2]*3;
    const x=screen[a],y=screen[a+1],bx=screen[b]-x,by=screen[b+1]-y,dx=screen[d]-x,dy=screen[d+1]-y;
    const det=bx*dy-by*dx;if(Math.abs(det)<1e-5)continue;
    const x0=Math.max(0,Math.floor(Math.min(x,x+bx,x+dx))),x1=Math.min(size-1,Math.ceil(Math.max(x,x+bx,x+dx)));
    const y0=Math.max(0,Math.floor(Math.min(y,y+by,y+dy))),y1=Math.min(size-1,Math.ceil(Math.max(y,y+by,y+dy)));
    for(let iy=y0;iy<=y1;iy++)for(let ix=x0;ix<=x1;ix++){
      const p=ix+.5-x,q=iy+.5-y,u=(p*dy-q*dx)/det,w=(q*bx-p*by)/det,h=1-u-w;
      if(Math.min(u,w,h)<-.000001)continue;
      const j=iy*size+ix,z=h*v[a+2]+u*v[b+2]+w*v[d+2];
      if(z<depth[j])continue;
      depth[j]=z;
      for(let k=0;k<3;k++)pixels[j*4+k]=h*c[a+k]+u*c[b+k]+w*c[d+k];
      pixels[j*4+3]=255;
    }
  }
  return pixels;
}
function gpuRenderer(canvas){
  const gl=canvas.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:false});
  if(!gl)return null;
  const program=gl.createProgram();
  for(const [type,source] of [
    [gl.VERTEX_SHADER,'attribute vec3 p,col;varying vec3 tint;void main(){gl_Position=vec4(p.xy,-p.z,1.);tint=col;}'],
    [gl.FRAGMENT_SHADER,'precision mediump float;varying vec3 tint;void main(){gl_FragColor=vec4(tint,1.);}']
  ]){
    const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);gl.attachShader(program,shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))return null;
  gl.useProgram(program);gl.enable(gl.DEPTH_TEST);gl.clearColor(0,0,0,0);
  function attribute(name,type,normalized){
    const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    const loc=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,3,type,normalized,0,0);
    return buffer;
  }
  const position=attribute('p',gl.FLOAT,false),color=attribute('col',gl.UNSIGNED_BYTE,true);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
  return mesh=>{
    gl.viewport(0,0,canvas.width,canvas.height);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER,position);gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER,color);gl.bufferData(gl.ARRAY_BUFFER,mesh.colors,gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_SHORT,0);
  };
}
function createVaultBlob(canvas){
  setup();
  let gpu;
  try{gpu=gpuRenderer(canvas)}catch{gpu=null}
  let ctx;
  function software(){
    const next=canvas.cloneNode(false);canvas.replaceWith(next);canvas=next;
    ctx=canvas.getContext('2d');gpu=null;
  }
  if(!gpu)software();
  let value='',paused=false,frame=0,idleTimer,last=null,birth=[],pulseTime=-2000;
  let time=0,inView=true,disposed=false;
  const lifetime=new AbortController();
  function draw(t){
    frame=0;
    const size=Math.min(gpu?850:390,Math.max(1,Math.round(canvas.clientWidth*Math.min(devicePixelRatio||1,2))));
    if(canvas.width!==size||canvas.height!==size){canvas.width=size;canvas.height=size}
    const age=t-pulseTime;
    const progress=birth.map(start=>paused?1:1-(1-Math.min(1,Math.max(0,(t-start)/340)))**3);
    if(!paused && last!==null)time+=Math.min(.12,(t-last)/1000);
    const keystroke=paused?0:Math.exp(-age/160)*Math.sin(age/55);
    const mesh=makeMesh(value,progress,time,keystroke);
    if(gpu)gpu(mesh);
    else if(ctx){
      const img=ctx.createImageData(size,size);
      img.data.set(rasterize(mesh,size));ctx.putImageData(img,0,0);
    }
    last=t;
    if(!paused){
      const frameBudget=gpu?1000/30:1000/22;
      idleTimer=setTimeout(schedule,Math.max(0,frameBudget-(performance.now()-t)-8));
    }
  }
  function schedule(){
    clearTimeout(idleTimer);
    if(disposed||frame||document.hidden||!inView||(!gpu&&!ctx))return;
    frame=requestAnimationFrame(t=>{
      frame=0;
      if(inView&&!document.hidden)draw(t);
    });
  }
  function refreshVisibility(){
    if(frame)cancelAnimationFrame(frame);
    frame=0;last=null;schedule();
  }
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();software();schedule()},{signal:lifetime.signal});
  const sizeObserver=typeof ResizeObserver==='function'?new ResizeObserver(schedule):null;
  const visibilityObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
    inView=entries[0].isIntersecting;
    refreshVisibility();
  }):null;
  sizeObserver?.observe(canvas.parentElement);
  visibilityObserver?.observe(canvas.parentElement);
  window.addEventListener('resize',schedule,{signal:lifetime.signal});
  document.addEventListener('visibilitychange',refreshVisibility,{signal:lifetime.signal});
  schedule();
  return {
    destroy(){
      disposed=true;
      clearTimeout(idleTimer);
      if(frame)cancelAnimationFrame(frame);
      sizeObserver?.disconnect();visibilityObserver?.disconnect();lifetime.abort();
      if(gpu)canvas.getContext('webgl')?.getExtension('WEBGL_lose_context')?.loseContext();
      birth=[];value='';
    },
    setCode(next){const now=performance.now();birth=Array.from(next,(c,i)=>value[i]===c?birth[i]:now);value=next;schedule()},
    pulse(){pulseTime=performance.now();schedule()},
    setPaused(v){paused=v;last=null;schedule()}
  };
}

const tag = 'jam-orbit-vault';
const numerals = Array.from({length:10}, (_, digit) => {
  const angle = digit * 36;
  return `<g transform="rotate(${angle}) translate(0 -82) rotate(${-angle})"><circle r="7.2" fill="#213b35" stroke="#749b88" stroke-width=".55"/><text y=".6" fill="#eff9e9" text-anchor="middle" dominant-baseline="central" font-family="monospace" font-size="10">${digit}</text></g>`;
}).join('');
const cells = '<span part="cell"></span>'.repeat(6);
class OrbitField extends HTMLElement {
  connectedCallback() {
    if (this.active) return;
    this.active = true;
    const root = this.shadowRoot || this.attachShadow({mode:'open'});
    root.innerHTML = `<div part="panel"><div part="orbit" aria-hidden="true"></div>
      <div part="mechanism"><div part="chamber"><span part="seal">✓</span></div>
      <div part="door"><svg part="face" aria-hidden="true" viewBox="-100 -100 200 200">${numerals}</svg><canvas part="blob" aria-hidden="true"></canvas></div></div>
      <span part="status">Orbital vault</span><button type="button" part="motion" aria-label="Pause animation">Ⅱ</button></div>
      <div part="entry"><div part="cells" aria-hidden="true">${cells}</div><slot></slot></div>`;
    this.stop = new AbortController();
    const opts = {signal:this.stop.signal};
    this.cells = Array.from(root.querySelectorAll('[part="cell"]'));
    const field = () => this.querySelector('input');
    const sync = () => this.paint(field()?.value || '');
    this.addEventListener('input',sync,opts);
    this.addEventListener('change',sync,opts);
    this.addEventListener('keyup',sync,opts);
    this.addEventListener('click',sync,opts);
    root.querySelector('slot').addEventListener('slotchange',()=>{if(!this.hasAttribute('data-reveal'))sync()},opts);
    this.inputObserver=new MutationObserver(()=>{if(!this.hasAttribute('data-reveal'))sync()});
    this.inputObserver.observe(this,{subtree:true,attributes:true,attributeFilter:['value','maxlength']});
    const canvas = root.querySelector('canvas');
    try { this.blob=createVaultBlob(canvas) } catch { /* The native input and dial still work. */ }
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const button=root.querySelector('button');
    this.paused=motion.matches;
    const update=()=>{
      this.blob?.setPaused(this.paused);
      this.toggleAttribute('data-still',this.paused);
      button.textContent=this.paused?'▷':'Ⅱ';
      button.setAttribute('aria-label',this.paused?'Play animation':'Pause animation');
    };
    button.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();this.paused=!this.paused;update()},opts);
    motion.addEventListener('change',()=>{this.paused=motion.matches;update()},opts);
    update();sync();this.setAttribute('data-ready','');
  }
  paint(raw) {
    if(!this.cells)return;
    const input=this.querySelector('input');
    const customLength=input && input.maxLength>0 && input.maxLength!==6;
    this.toggleAttribute('data-native',!!customLength);
    const digits=String(raw??'').replace(/\D/g,'').slice(0,6);
    if(this.digits!==digits){
      this.blob?.setCode(digits);
      if(digits && !this.paused)this.blob?.pulse();
    }
    this.digits=digits;
    const caret=input?.selectionStart??digits.length;
    this.cells.forEach((cell,i)=>{
      cell.textContent=digits[i]||'';
      cell.setAttribute('part',i===Math.min(caret,5)?'cell current':'cell');
    });
  }
  disconnectedCallback(){
    this.active=false;this.digits='';this.cells=null;this.stop?.abort();this.inputObserver?.disconnect();
    this.blob?.destroy();this.blob=null;this.shadowRoot?.replaceChildren();
  }
}
if(!customElements.get(tag))customElements.define(tag,OrbitField);

// Only call from the host app's confirmed OTP-success branch. A short-lived
// separate element survives a session listener immediately unmounting the form.
async function vaultUnlocked(digits) {
  if(!/^\d{6}$/.test(digits)||document.hidden)return;
  let overlay;
  try {
    overlay=document.createElement(tag);
    overlay.setAttribute('data-reveal','');
    overlay.setAttribute('role','status');overlay.setAttribute('aria-label','Vault unlocked');
    document.body.append(overlay);
    overlay.paint(digits);
    overlay.shadowRoot.querySelector('[part="status"]').textContent='Vault unlocked';
    await new Promise(resolve=>setTimeout(resolve,matchMedia('(prefers-reduced-motion: reduce)').matches?250:1050));
  } catch { /* Presentation must never prevent a valid session from opening. */ }
  finally { overlay?.remove(); }
}

globalThis.JamOrbit = Object.freeze({unlock: vaultUnlocked});
})();
