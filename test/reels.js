const http=require('node:http'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const T='x'.repeat(32); const calls=[];
const mock=http.createServer((req,res)=>{let b=[];req.on('data',d=>b.push(d));req.on('end',()=>{const body=Buffer.concat(b);calls.push({url:req.url,method:req.method,auth:req.headers.authorization,len:body.length,json:req.headers['content-type']==='application/json'?JSON.parse(body.toString()||'{}'):null});res.setHeader('content-type','application/json');
 if(req.url.startsWith('/videos/')){ if(req.headers.authorization!=='Bearer '+T){res.statusCode=401;return res.end('{}');} res.setHeader('content-type','video/mp4'); return res.end(Buffer.alloc(60000,1)); }
 if(req.url.startsWith('/up/')) return res.end('{"success":true}');
 if(/me\/accounts/.test(req.url)) return res.end(JSON.stringify({data:[{id:'777',access_token:'PT'}]}));
 if(/video_reels/.test(req.url)){ const j=JSON.parse(body.toString()); if(j.upload_phase==='start') return res.end(JSON.stringify({video_id:'123456',upload_url:'http://127.0.0.1:'+mock.address().port+'/up/123456'})); return res.end('{"success":true}'); }
 res.end('{}');});});
mock.listen(0,async()=>{const mp=mock.address().port,P=18799;
 const srv=spawn('node',['server.js'],{env:{...process.env,PORT:String(P),RUNNER_TOKEN:T,REGISTRY_FILE:'/tmp/rt.json',META_GRAPH_URL:`http://127.0.0.1:${mp}/v1`,META_SYSTEM_USER_TOKEN:'SU',META_PAGE_ID:'777',STUDIO_VIDEO_BASE:`http://127.0.0.1:${mp}/videos/`},stdio:'inherit'});
 await new Promise(r=>setTimeout(r,1200));
 const call=(b)=>fetch(`http://127.0.0.1:${P}/meta/reel`,{method:'POST',headers:{authorization:'Bearer '+T,'content-type':'application/json'},body:JSON.stringify(b)}).then(async r=>[r.status,await r.json()]);
 try{
  assert.equal((await call({video:'../x.mp4'}))[0],400);
  assert.equal((await call({video:'script-1.mp4',scheduledTime:Math.floor(Date.now()/1000)+60}))[0],400);
  let r=await call({video:'script-1.mp4',description:'Hello'}); console.log(r); assert.equal(r[0],200); assert.equal(r[1].state,'PUBLISHED');
  const up=calls.find(c=>c.url.startsWith('/up/')); assert.equal(up.auth,'OAuth PT'); assert.equal(up.len,60000);
  r=await call({video:'script-1.mp4',description:'Hi',scheduledTime:Math.floor(Date.now()/1000)+3600}); assert.equal(r[1].state,'SCHEDULED');
  const fin=calls.filter(c=>c.json&&c.json.upload_phase==='finish').pop(); assert.ok(fin.json.scheduled_publish_time);
  console.log('reel tests ok');
 } finally { srv.kill(); mock.close(); }
});
